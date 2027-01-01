// `native-licenses-lib.mjs` saf parçalarının testleri (node:test). Jest koşusu bunu
// `test/nativeLicenses.test.ts` içinden çalıştırır; tek başına: node --test scripts/native-licenses-lib.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import {
  IOS_NOT_SUPPORTED,
  buildNativeEntries,
  classifyPomLicense,
  copyrightLines,
  diffSections,
  GOOGLE_TERMS_URL_APP,
  googleTermsOfPomChain,
  legalFilesOfArchive,
  normalizeGoogleTermsUrl,
  licenseOfPomChain,
  npmPackageOfPath,
  parseNativeReport,
  parsePom,
  parseXml,
  quoteForCmd,
  readZipEntries,
  readZipEntry,
  serializeNativeData,
  toSection,
  undoPrebuildScripts,
} from './native-licenses-lib.mjs';
import { InterruptedError, gradleReport, run } from './scan-native-licenses.mjs';

/** Paketteki tam Apache-2.0 metni (madde 4(c) "(c) You must retain ..." satırı dahil). */
const APACHE_FULL = readFileSync(
  new URL('./license-texts/Apache-2.0.txt', import.meta.url),
  'utf8',
);

/** Test için küçük zip yazıcısı (method 0 = saklanan, 8 = deflate). */
function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content, method = 8] of files) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

const pom = ({
  group = 'com.example',
  artifact,
  version = '1.0.0',
  extra = '',
}) => `<?xml version="1.0" encoding="UTF-8"?>
<!-- yorum: <licenses><license><name>GPL</name></license></licenses> -->
<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <modelVersion>4.0.0</modelVersion>
  <groupId>${group}</groupId>
  <artifactId>${artifact}</artifactId>
  <version>${version}</version>
  ${extra}
  <dependencies>
    <dependency><groupId>x</groupId><artifactId>y</artifactId><version>1</version></dependency>
  </dependencies>
</project>`;

const APACHE_POM = (artifact, extra = '') =>
  pom({
    artifact,
    extra: `<packaging>aar</packaging>
  <licenses><license><name>The Apache Software License, Version 2.0</name><url>http://www.apache.org/licenses/LICENSE-2.0.txt</url></license></licenses>
  <developers><developer><name>The Android Open Source Project</name></developer></developers>${extra}`,
  });

const STANDARD = {
  'Apache-2.0': 'Apache License\nVersion 2.0, January 2004',
  MIT: 'Permission is hereby granted, free of charge',
  'BSD-2-Clause': 'Redistribution and use (2)',
  'BSD-3-Clause': 'Redistribution and use (3)',
};

/** Sahte dosya sistemi + rapor. */
function fixture(components, files, unresolved = []) {
  const map = new Map(Object.entries(files));
  return {
    report: parseNativeReport({
      format: 1,
      configuration: 'releaseRuntimeClasspath',
      components,
      unresolved,
    }),
    readFile: (path) => {
      if (!map.has(path)) throw new Error(`ENOENT ${path}`);
      const value = map.get(path);
      return Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    },
  };
}

describe('XML ve POM', () => {
  it('yorum, CDATA, varlık ve ad alanı önekini çözer; bozuk XML hata atar', () => {
    const root = parseXml(
      '<?xml version="1.0"?><a:x k="v>"><!-- <y/> --><y>1 &amp; 2</y><z><![CDATA[<b>]]></z><w/></a:x>',
    );
    const x = root.children[0];
    assert.equal(x.name, 'x');
    assert.deepEqual(
      x.children.map((c) => [c.name, c.text]),
      [
        ['y', '1 & 2'],
        ['z', '<b>'],
        ['w', ''],
      ],
    );
    const bom = String.fromCharCode(0xfeff);
    assert.equal(parseXml(`${bom}<a>x</a>`).children[0].text, 'x');
    assert.throws(() => parseXml('<a><b></a>'));
    assert.throws(() => parseXml('<a>'));
  });

  it('POM: lisanslar, kuruluş, geliştiriciler, üst POM; bağımlılık içindeki adlar karışmaz', () => {
    const parsed = parsePom(
      pom({
        artifact: 'glide',
        extra: `<name>Glide</name><packaging>aar</packaging>
  <parent><groupId>com.example</groupId><artifactId>parent</artifactId><version>2</version></parent>
  <organization><name>Example Inc.</name></organization>
  <licenses>
    <license><name>Simplified BSD License</name></license>
    <license><name>The MIT License</name></license>
    <license><name>The Apache Software License, Version 2.0</name></license>
  </licenses>
  <developers><developer><name>Sam</name></developer><developer><organization>Acme</organization></developer></developers>`,
      }),
    );
    assert.equal(parsed.artifactId, 'glide');
    assert.equal(parsed.name, 'Glide');
    assert.equal(parsed.packaging, 'aar');
    assert.deepEqual(parsed.parent, { groupId: 'com.example', artifactId: 'parent', version: '2' });
    assert.equal(parsed.organization, 'Example Inc.');
    assert.deepEqual(parsed.developers, ['Sam', 'Acme']);
    assert.equal(parsed.licenses.length, 3);
    assert.throws(() => parsePom('<html></html>'), /POM değil/);
  });

  it('çözülmemiş ${...} özelliği boş sayılır; packaging yoksa jar', () => {
    const parsed = parsePom(
      pom({ artifact: 'a', extra: '<organization><name>${project.org}</name></organization>' }),
    );
    assert.equal(parsed.organization, '');
    assert.equal(parsed.packaging, 'jar');
  });
});

describe('POM lisansı → SPDX', () => {
  const spdx = (name, url = '') => classifyPomLicense({ name, url }).spdx;

  it('bilinen adlar ve adresler', () => {
    assert.equal(spdx('The Apache Software License, Version 2.0'), 'Apache-2.0');
    assert.equal(spdx('Apache License 2.0'), 'Apache-2.0');
    assert.equal(spdx('Apache-2.0'), 'Apache-2.0');
    assert.equal(spdx('', 'https://www.apache.org/licenses/LICENSE-2.0.txt'), 'Apache-2.0');
    assert.equal(spdx('MIT License'), 'MIT');
    assert.equal(spdx('The MIT License (MIT)'), 'MIT');
    assert.equal(spdx('', 'https://opensource.org/licenses/MIT'), 'MIT');
    assert.equal(spdx('New BSD License'), 'BSD-3-Clause');
    assert.equal(spdx('BSD 3-Clause'), 'BSD-3-Clause');
    assert.equal(spdx('Simplified BSD License'), 'BSD-2-Clause');
    assert.equal(spdx('', 'https://opensource.org/licenses/BSD-2-Clause'), 'BSD-2-Clause');
  });

  it('belirsiz, korumalı (copyleft) ve açık kaynak olmayan lisans eşlenmez (elle bakılır)', () => {
    assert.equal(spdx('BSD'), null);
    assert.equal(spdx('Apache License 1.1'), null);
    assert.equal(spdx('GNU General Public License, version 2'), null);
    assert.equal(spdx('Eclipse Public License 2.0'), null);
    const sdk = classifyPomLicense({
      name: 'Android Software Development Kit License',
      url: 'https://developer.android.com/studio/terms.html',
    });
    assert.equal(sdk.spdx, null);
    assert.match(sdk.reason, /açık kaynak değil/);
  });

  it('ad yazılmış ama tanınmıyorsa adres ne derse desin HATA; ek şartlı/benzer lisanslar HATA (Ö-1)', () => {
    const APACHE_URL = 'https://www.apache.org/licenses/LICENSE-2.0';
    const MIT_URL = 'https://opensource.org/licenses/MIT';
    for (const [name, url] of [
      ['GNU General Public License v2', APACHE_URL],
      ['Proprietary', APACHE_URL],
      ['Commercial license', MIT_URL],
      ['Apache License 2.0 (with Commons Clause)', ''],
      ['Apache 2.0 with LLVM Exception', APACHE_URL],
      ['BSD-3-Clause-Clear', ''],
      ['BSD 2-Clause Patent', ''],
      ['Apache License 2.0 with Classpath Exception', ''],
      ['MIT No Attribution', ''],
    ]) {
      const result = classifyPomLicense({ name, url });
      assert.equal(result.spdx, null, name);
      assert.match(result.reason, /bilinmeyen lisans/, name);
    }
  });

  it('ad ile adres çelişirse eşlenmez', () => {
    const result = classifyPomLicense({
      name: 'MIT',
      url: 'https://www.apache.org/licenses/LICENSE-2.0',
    });
    assert.equal(result.spdx, null);
    assert.match(result.reason, /farklı lisans/);
  });

  it('zincirde lisansı olan ilk POM kullanılır; çoklu lisans hepsiyle (AND); biri bilinmezse hata', () => {
    const child = parsePom(pom({ artifact: 'child' }));
    const parent = parsePom(APACHE_POM('parent'));
    assert.deepEqual(licenseOfPomChain([child, parent]), { spdx: ['Apache-2.0'], problem: null });
    assert.match(licenseOfPomChain([child]).problem, /lisans yok/);
    const multi = parsePom(
      pom({
        artifact: 'm',
        extra:
          '<licenses><license><name>Simplified BSD License</name></license><license><name>MIT</name></license></licenses>',
      }),
    );
    assert.deepEqual(licenseOfPomChain([multi]).spdx, ['BSD-2-Clause', 'MIT']);
    const bad = parsePom(
      pom({
        artifact: 'b',
        extra:
          '<licenses><license><name>MIT</name></license><license><name>LGPL 2.1</name></license></licenses>',
      }),
    );
    assert.match(licenseOfPomChain([bad]).problem, /bilinmeyen lisans "LGPL 2.1"/);
  });

  it("<licenses> var ama girdi okunamıyorsa (${...}) üst POM'a düşülmez, HATA (K2)", () => {
    const unresolved = parsePom(
      pom({
        artifact: 'u',
        extra:
          '<licenses><license><name>${license.name}</name><url>${license.url}</url></license></licenses>',
      }),
    );
    assert.equal(unresolved.unreadableLicenses, 1);
    const parent = parsePom(APACHE_POM('parent'));
    assert.match(licenseOfPomChain([unresolved, parent]).problem, /okunamadı/);
  });
});

describe('jar / aar okuma', () => {
  it('saklanan ve deflate girdiler; META-INF LICENSE ve NOTICE; aar içindeki classes.jar', () => {
    const inner = makeZip([
      ['META-INF/NOTICE.txt', 'Glide\nCopyright 2014 Google, Inc.\r\n'],
      ['com/x/A.class', Buffer.from([0xca, 0xfe])],
    ]);
    const aar = makeZip([
      ['AndroidManifest.xml', '<manifest/>', 0],
      ['classes.jar', inner, 0],
      ['META-INF/', '', 0],
      ['META-INF/LICENSE', 'Copyright (c) Example\n\nPermission is hereby granted\n', 8],
    ]);
    assert.deepEqual(
      readZipEntries(aar).map((entry) => entry.name),
      ['AndroidManifest.xml', 'classes.jar', 'META-INF/', 'META-INF/LICENSE'],
    );
    assert.deepEqual(legalFilesOfArchive(aar), {
      license: 'Copyright (c) Example\n\nPermission is hereby granted',
      notice: 'Glide\nCopyright 2014 Google, Inc.',
    });
    assert.deepEqual(legalFilesOfArchive(makeZip([['a.class', 'x']])), { license: '', notice: '' });
    assert.throws(() => readZipEntries(Buffer.from('zip değil')), /zip değil/);
  });

  it('ZIP64 işaretli girdi (boy veya konum 0xFFFFFFFF) açık hata verir', () => {
    const centralOf = (zip) => zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    for (const field of [20, 24, 42]) {
      const zip = makeZip([['META-INF/LICENSE', 'MIT', 0]]);
      zip.writeUInt32LE(0xffffffff, centralOf(zip) + field);
      assert.throws(() => readZipEntries(zip), /ZIP64 girdisi desteklenmiyor: META-INF\/LICENSE/);
    }
  });

  it('verisi arşiv sonunu aşan girdi sessizce kırpılmaz, hata verir', () => {
    const zip = makeZip([['META-INF/LICENSE', 'Copyright (c) Example', 0]]);
    const [entry] = readZipEntries(zip);
    assert.equal(readZipEntry(zip, entry).toString('utf8'), 'Copyright (c) Example');
    assert.throws(() => readZipEntry(zip, { ...entry, compressedSize: zip.length }), /kesik/);
    assert.throws(() => readZipEntry(zip, { ...entry, localOffset: zip.length - 4 }), /bozuk/);
  });

  it('telif satırları: genel cümleler ve Apache ekindeki şablon satırı alınmaz', () => {
    const text = [
      'Copyright 2019 Square, Inc.',
      'the above copyright notice and this permission notice',
      'Copyright [yyyy] [name of copyright owner]',
      '(c) 2020 Someone',
      'Copyright 2019 Square, Inc.',
    ].join('\n');
    assert.equal(copyrightLines(text), 'Copyright 2019 Square, Inc.\n(c) 2020 Someone');
  });

  it('tam Apache-2.0 metninde telif satırı yok: 4(c) maddesi telif sayılmaz (Ö-2)', () => {
    assert.match(APACHE_FULL, /\(c\) You must retain/);
    assert.equal(copyrightLines(APACHE_FULL), '');
    assert.equal(copyrightLines('(c) Copyright 2020 X\n(c) you must'), '(c) Copyright 2020 X');
  });
});

describe('Gradle raporu', () => {
  it('biçim ve koordinat denetimi', () => {
    const report = parseNativeReport(
      JSON.stringify({
        format: 1,
        configuration: 'releaseRuntimeClasspath',
        components: [{ coordinate: 'a:b:1', pom: '/p.pom', parents: ['/q.pom'], artifact: null }],
        unresolved: ['x:y:1: bulunamadı'],
      }),
    );
    assert.deepEqual(report.components[0], {
      coordinate: 'a:b:1',
      group: 'a',
      module: 'b',
      version: '1',
      pom: '/p.pom',
      parents: ['/q.pom'],
      packaging: 'jar',
      artifact: null,
    });
    assert.deepEqual(report.unresolved, ['x:y:1: bulunamadı']);
    assert.throws(() => parseNativeReport({ format: 2, components: [] }), /format 1/);
    assert.throws(
      () => parseNativeReport({ format: 1, components: [{ coordinate: 'a:b' }] }),
      /bozuk koordinat/,
    );
  });

  it('node_modules altındaki yol npm paketine bağlanır', () => {
    assert.equal(
      npmPackageOfPath('/w/node_modules/expo-image/local-maven-repo/host/exp/x/1/x-1.pom'),
      'expo-image',
    );
    assert.equal(
      npmPackageOfPath('C:\\w\\node_modules\\@scope\\pkg\\android\\maven\\a.pom'),
      '@scope/pkg',
    );
    assert.equal(
      npmPackageOfPath('/home/u/.gradle/caches/modules-2/files-2.1/a/b/1/h/b-1.pom'),
      null,
    );
    assert.equal(npmPackageOfPath(null), null);
  });
});

describe('liste üretimi', () => {
  const CACHE = '/home/runner/.gradle/caches/modules-2/files-2.1';

  it('örnek rapordan satırlar: lisans, telif, NOTICE, standart metin, sıralama, atlananlar', () => {
    const glideJar = makeZip([
      ['META-INF/LICENSE', 'Copyright 2014 Google, Inc. All rights reserved.\n\nBSD terms'],
      ['META-INF/NOTICE', 'Glide NOTICE'],
    ]);
    const { report, readFile } = fixture(
      [
        {
          coordinate: 'com.github.bumptech.glide:glide:4.16.0',
          pom: `${CACHE}/glide.pom`,
          parents: [],
          packaging: 'aar',
          artifact: `${CACHE}/glide.aar`,
        },
        {
          coordinate: 'androidx.core:core:1.16.0',
          pom: `${CACHE}/core.pom`,
          parents: [],
          packaging: 'aar',
          artifact: `${CACHE}/core.aar`,
        },
        {
          coordinate: 'com.squareup.okio:okio:3.9.0',
          pom: `${CACHE}/okio.pom`,
          parents: [`${CACHE}/okio-parent.pom`],
          artifact: `${CACHE}/okio.jar`,
        },
        {
          coordinate: 'org.jetbrains.kotlin:kotlin-bom:2.1.0',
          pom: `${CACHE}/bom.pom`,
          parents: [],
          packaging: 'pom',
          artifact: null,
        },
        {
          coordinate: 'host.exp.exponent:expo.modules.image:3.0.0',
          pom: '/w/node_modules/expo-image/local-maven-repo/x.pom',
          parents: [],
          artifact: '/w/node_modules/expo-image/local-maven-repo/x.aar',
        },
      ],
      {
        [`${CACHE}/glide.pom`]: pom({
          group: 'com.github.bumptech.glide',
          artifact: 'glide',
          version: '4.16.0',
          extra:
            '<licenses><license><name>Simplified BSD License</name></license><license><name>The Apache Software License, Version 2.0</name></license></licenses>',
        }),
        [`${CACHE}/glide.aar`]: makeZip([['classes.jar', glideJar, 0]]),
        [`${CACHE}/core.pom`]: APACHE_POM('core'),
        // Jar'da tam Apache-2.0 metni var (telif satırı yok; 4(c) telif sayılmamalı, Ö-2).
        [`${CACHE}/core.aar`]: makeZip([
          [
            'classes.jar',
            makeZip([
              ['A.class', 'x'],
              ['META-INF/LICENSE.txt', APACHE_FULL],
            ]),
            0,
          ],
        ]),
        [`${CACHE}/okio.pom`]: pom({
          artifact: 'okio',
          extra:
            '<parent><groupId>com.squareup.okio</groupId><artifactId>parent</artifactId><version>3</version></parent>',
        }),
        [`${CACHE}/okio-parent.pom`]: pom({
          artifact: 'parent',
          extra:
            '<organization><name>Square, Inc.</name></organization><licenses><license><url>https://www.apache.org/licenses/LICENSE-2.0.txt</url></license></licenses>',
        }),
        [`${CACHE}/okio.jar`]: makeZip([['okio/A.class', 'x']]),
        [`${CACHE}/bom.pom`]: pom({ artifact: 'kotlin-bom', extra: '<packaging>pom</packaging>' }),
      },
    );
    const result = buildNativeEntries({
      report,
      readFile,
      jsNames: new Set(['expo-image']),
      standardTexts: STANDARD,
      overrides: [],
    });
    assert.deepEqual(result.problems, []);
    // POM'dan kurulan (tahmini) telif satırları uyarı listesinde, elle bakılsın diye (K1).
    assert.deepEqual(result.warnings, [
      'androidx.core:core:1.16.0: telif POM\'dan kuruldu ("Copyright (c) The Android Open Source Project"); elle bakılmalı',
      'com.squareup.okio:okio:3.9.0: telif POM\'dan kuruldu ("Copyright (c) Square, Inc."); elle bakılmalı',
    ]);
    assert.equal(result.skipped.length, 2);
    assert.deepEqual(
      result.entries.map((entry) => [entry.name, entry.version, entry.license, entry.copyright]),
      [
        [
          'androidx.core:core',
          '1.16.0',
          'Apache-2.0',
          'Copyright (c) The Android Open Source Project',
        ],
        [
          'com.github.bumptech.glide:glide',
          '4.16.0',
          'BSD-2-Clause AND Apache-2.0',
          'Copyright 2014 Google, Inc. All rights reserved.',
        ],
        ['com.squareup.okio:okio', '3.9.0', 'Apache-2.0', 'Copyright (c) Square, Inc.'],
      ],
    );
    const glide = result.entries[1];
    assert.equal(glide.notice, 'Glide NOTICE');
    assert.match(glide.text, /BSD terms/);
    assert.equal(glide.standardText, undefined);
    assert.equal(glide.copyrightFromPom, undefined);
    const core = result.entries[0];
    assert.match(core.text, /^\s*Apache License\n/);
    assert.match(core.text, /\(c\) You must retain/);
    assert.equal(core.standardText, undefined);
    assert.equal(core.copyrightFromPom, true);
    const okio = result.entries[2];
    assert.equal(okio.text, STANDARD['Apache-2.0']);
    assert.equal(okio.standardText, true);
    assert.equal(okio.copyrightFromPom, true);
  });

  it('boş Gradle raporu HATA (Ö-3)', () => {
    const { report, readFile } = fixture([], {});
    const result = buildNativeEntries({
      report,
      readFile,
      jsNames: new Set(),
      standardTexts: STANDARD,
      overrides: [],
    });
    assert.deepEqual(result.problems, ['Gradle raporunda hiç modül yok']);
    assert.deepEqual(result.entries, []);
  });

  it("lisansı ya da telifi belirlenemeyen, POM'u olmayan, npm listesinde olmayan koordinat HATA", () => {
    const { report, readFile } = fixture(
      [
        { coordinate: 'a:nolicense:1', pom: `${CACHE}/n.pom`, artifact: `${CACHE}/n.jar` },
        { coordinate: 'a:nocopyright:1', pom: `${CACHE}/c.pom`, artifact: `${CACHE}/n.jar` },
        { coordinate: 'a:nopom:1', pom: null, artifact: null },
        { coordinate: 'a:gms:1', pom: `${CACHE}/g.pom`, artifact: `${CACHE}/n.jar` },
        { coordinate: 'a:npm:1', pom: '/w/node_modules/expo-foo/m/a.pom', artifact: null },
        { coordinate: 'a:noartifact:1', pom: `${CACHE}/ok.pom`, artifact: null },
      ],
      {
        [`${CACHE}/n.pom`]: pom({ artifact: 'nolicense' }),
        [`${CACHE}/c.pom`]: pom({
          artifact: 'nocopyright',
          extra: '<licenses><license><name>MIT</name></license></licenses>',
        }),
        [`${CACHE}/g.pom`]: pom({
          artifact: 'gms',
          extra:
            '<licenses><license><name>Android Software Development Kit License</name><url>https://developer.android.com/studio/terms.html</url></license></licenses>',
        }),
        [`${CACHE}/ok.pom`]: APACHE_POM('noartifact'),
        [`${CACHE}/n.jar`]: makeZip([['A.class', 'x']]),
      },
      ['com.example:missing:1.0: Could not find'],
    );
    const result = buildNativeEntries({
      report,
      readFile,
      jsNames: new Set(),
      standardTexts: STANDARD,
      overrides: [],
    });
    assert.match(result.problems[0], /Gradle çözemedi: com.example:missing/);
    assert.match(result.problems[1], /a:nolicense:1: POM'da ve üst POM'larda lisans yok/);
    assert.match(result.problems[2], /a:nocopyright:1: telif sahibi bilinmiyor/);
    assert.match(result.problems[3], /a:nopom:1: POM bulunamadı/);
    assert.match(result.problems[4], /a:gms:1: açık kaynak değil/);
    assert.match(result.problems[5], /expo-foo npm paketinden geliyor ama JS listesinde yok/);
    // Paketleme türü pom değil ve yapıtı çözülemedi: LICENSE/NOTICE aranamadı, HATA (Ö-4).
    assert.match(result.problems[6], /a:noartifact:1: yapıt dosyası \(aar\/jar\) çözülemedi/);
    assert.equal(result.problems.length, 7);
    assert.deepEqual(result.entries, []);
  });

  it('com.google.android.gms yapıtları HATA değil, Google bileşenleri listesine ayrılır (karar 55)', () => {
    const SDK_LICENSE =
      '<licenses><license><name>Android Software Development Kit License</name><url>https://developer.android.com/studio/terms.html</url></license></licenses>';
    const { report, readFile } = fixture(
      [
        {
          coordinate: 'com.google.android.gms:play-services-location:21.3.0',
          pom: `${CACHE}/loc.pom`,
          parents: [],
          packaging: 'aar',
          artifact: `${CACHE}/loc.aar`,
        },
        // Aynı koordinat iki kez: tek satır.
        {
          coordinate: 'com.google.android.gms:play-services-location:21.3.0',
          pom: `${CACHE}/loc.pom`,
          parents: [],
          artifact: `${CACHE}/loc.aar`,
        },
        // Şart üst POM'da, adres http: https'e çevrilir.
        {
          coordinate: 'com.google.android.gms:play-services-base:18.5.0',
          pom: `${CACHE}/base.pom`,
          parents: [`${CACHE}/base-parent.pom`],
          artifact: null,
        },
        // Aynı grupta açık kaynak lisanslı yapıt olağan satır olur.
        {
          coordinate: 'com.google.android.gms:oss-lib:1.0.0',
          pom: `${CACHE}/oss.pom`,
          parents: [],
          artifact: `${CACHE}/oss.jar`,
        },
        // Başka gruptaki Google şartı HATA kalır.
        {
          coordinate: 'com.google.firebase:firebase-x:1.0.0',
          pom: `${CACHE}/fb.pom`,
          parents: [],
          artifact: `${CACHE}/oss.jar`,
        },
        // Gruptaki şart adresi developer.android.com değilse HATA.
        {
          coordinate: 'com.google.android.gms:play-services-bad:1.0.0',
          pom: `${CACHE}/bad.pom`,
          parents: [],
          artifact: null,
        },
        // Gruptaki bilinmeyen lisans HATA (Google şartı değil).
        {
          coordinate: 'com.google.android.gms:play-services-odd:1.0.0',
          pom: `${CACHE}/odd.pom`,
          parents: [],
          artifact: null,
        },
      ],
      {
        [`${CACHE}/loc.pom`]: pom({
          group: 'com.google.android.gms',
          artifact: 'play-services-location',
          version: '21.3.0',
          extra: `<packaging>aar</packaging>${SDK_LICENSE}`,
        }),
        [`${CACHE}/loc.aar`]: makeZip([['classes.jar', makeZip([['A.class', 'x']]), 0]]),
        [`${CACHE}/base.pom`]: pom({
          group: 'com.google.android.gms',
          artifact: 'play-services-base',
        }),
        [`${CACHE}/base-parent.pom`]: pom({
          artifact: 'parent',
          extra:
            '<licenses><license><name>Android Software Development Kit License</name><url>http://developer.android.com/studio/terms</url></license></licenses>',
        }),
        [`${CACHE}/oss.pom`]: APACHE_POM('oss-lib'),
        [`${CACHE}/oss.jar`]: makeZip([['A.class', 'x']]),
        [`${CACHE}/fb.pom`]: pom({
          group: 'com.google.firebase',
          artifact: 'firebase-x',
          extra: SDK_LICENSE,
        }),
        [`${CACHE}/bad.pom`]: pom({
          artifact: 'play-services-bad',
          extra:
            '<licenses><license><name>Android Software Development Kit License</name><url>https://ornek.test/terms</url></license></licenses>',
        }),
        [`${CACHE}/odd.pom`]: pom({
          artifact: 'play-services-odd',
          extra: '<licenses><license><name>Proprietary</name></license></licenses>',
        }),
      },
    );
    const result = buildNativeEntries({
      report,
      readFile,
      jsNames: new Set(),
      standardTexts: STANDARD,
      overrides: [],
    });
    assert.deepEqual(result.google, [
      {
        name: 'play-services-base',
        version: '18.5.0',
        terms: 'Android Software Development Kit License',
        termsUrl: 'https://developer.android.com/studio/terms',
      },
      {
        name: 'play-services-location',
        version: '21.3.0',
        terms: 'Android Software Development Kit License',
        termsUrl: 'https://developer.android.com/studio/terms.html',
      },
    ]);
    assert.deepEqual(
      result.entries.map((entry) => [entry.name, entry.license]),
      [['com.google.android.gms:oss-lib', 'Apache-2.0']],
    );
    assert.equal(result.problems.length, 3);
    assert.match(result.problems[0], /com\.google\.firebase:firebase-x:1\.0\.0: açık kaynak değil/);
    assert.match(
      result.problems[1],
      /play-services-bad:1\.0\.0: .*developer\.android\.com adresi eksik/,
    );
    assert.match(result.problems[2], /play-services-odd:1\.0\.0: Google şartı değil/);

    const section = toSection(result.entries, result.google);
    assert.equal(section.google.length, 2);
    const json = JSON.parse(serializeNativeData({ android: section }));
    assert.equal(json.android.google[1].name, 'play-services-location');
    // --check: Google satırındaki değişiklik de fark sayılır.
    const changed = toSection(result.entries, [
      result.google[0],
      { ...result.google[1], termsUrl: 'https://developer.android.com/studio/terms' },
    ]);
    assert.deepEqual(diffSections(section, changed), {
      same: false,
      added: [],
      removed: [],
      changed: ['google:play-services-location@21.3.0'],
    });
    assert.equal(diffSections(section, toSection(result.entries, result.google)).same, true);
  });

  it('Google şartı: birden çok girdi ya da adsız girdi HATA', () => {
    const chain = (licenses) => [{ licenses, unreadableLicenses: 0 }];
    const URL = 'https://developer.android.com/studio/terms';
    const NAME = 'Android Software Development Kit License';
    assert.deepEqual(googleTermsOfPomChain(chain([{ name: NAME, url: URL }])), {
      terms: { name: NAME, url: URL },
      problem: null,
    });
    assert.match(
      googleTermsOfPomChain(
        chain([
          { name: NAME, url: URL },
          { name: 'MIT', url: '' },
        ]),
      ).problem,
      /birden çok/,
    );
    assert.match(googleTermsOfPomChain(chain([{ name: '', url: URL }])).problem, /şartının adı/);
    assert.match(googleTermsOfPomChain([]).problem, /lisans yok/);
  });

  it('Google şart adresi uygulamanın kuralına göre normalize edilir; olmayan HATA (K-2)', () => {
    const chain = (url) => [
      {
        licenses: [{ name: 'Android Software Development Kit License', url }],
        unreadableLicenses: 0,
      },
    ];
    // Şema ve sunucu adı küçültülür, http → https, yol korunur; çıktı uygulama kuralına uyar.
    for (const [raw, expected] of [
      ['HTTPS://Developer.Android.com/studio/terms', 'https://developer.android.com/studio/terms'],
      [
        'http://developer.android.com/studio/terms.html',
        'https://developer.android.com/studio/terms.html',
      ],
      [
        ' https://DEVELOPER.ANDROID.COM/Studio/Terms ',
        'https://developer.android.com/Studio/Terms',
      ],
    ]) {
      const { terms } = googleTermsOfPomChain(chain(raw));
      assert.equal(terms.url, expected);
      assert.match(terms.url, GOOGLE_TERMS_URL_APP);
      assert.equal(normalizeGoogleTermsUrl(raw), expected);
    }
    for (const raw of [
      'https://developer.android.com.ornek.test/studio/terms',
      'https://user@developer.android.com/studio/terms',
      'https://developer.android.com:8443/studio/terms',
      'ftp://developer.android.com/studio/terms',
      'developer.android.com/studio/terms',
      '',
    ]) {
      assert.equal(normalizeGoogleTermsUrl(raw), null, raw);
      assert.match(googleTermsOfPomChain(chain(raw)).problem, /adresi eksik ya da geçersiz/);
    }
  });

  it('Google grubunda şart adı Android SDK şartı değilse HATA, adres doğru olsa da (K-3)', () => {
    const chain = (name) => [
      {
        licenses: [{ name, url: 'https://developer.android.com/studio/terms' }],
        unreadableLicenses: 0,
      },
    ];
    for (const name of ['Google Play Services Terms', 'Proprietary', 'Android SDK License 2']) {
      assert.match(googleTermsOfPomChain(chain(name)).problem, /şartının adı/, name);
    }
    // Harf büyüklüğü ve noktalama farkı aynı ad sayılır; POM'daki yazım korunur.
    const { terms } = googleTermsOfPomChain(chain('ANDROID Software Development Kit License.'));
    assert.equal(terms.name, 'ANDROID Software Development Kit License.');
  });

  it('yapıtı çözülemeyen modül yalnız elle bakılmış istisnayla (allowMissingArtifact) uyarıya iner', () => {
    const { report, readFile } = fixture(
      [{ coordinate: 'a:noartifact:1', pom: `${CACHE}/ok.pom`, artifact: null }],
      { [`${CACHE}/ok.pom`]: APACHE_POM('noartifact') },
    );
    const result = buildNativeEntries({
      report,
      readFile,
      jsNames: new Set(),
      standardTexts: STANDARD,
      overrides: [{ match: (c) => c === 'a:noartifact:1', allowMissingArtifact: true }],
    });
    assert.deepEqual(result.problems, []);
    assert.match(result.warnings[0], /yapıt dosyası yok \(NATIVE_OVERRIDES izni\)/);
    assert.equal(result.entries.length, 1);
  });

  it('elle bakılmış istisna lisansı ve telifi verir', () => {
    const { report, readFile } = fixture(
      [{ coordinate: 'a:b:1', pom: `${CACHE}/b.pom`, artifact: `${CACHE}/b.jar` }],
      {
        [`${CACHE}/b.pom`]: pom({ artifact: 'b' }),
        [`${CACHE}/b.jar`]: makeZip([['A.class', 'x']]),
      },
    );
    const result = buildNativeEntries({
      report,
      readFile,
      jsNames: new Set(),
      standardTexts: STANDARD,
      overrides: [
        { match: (c) => c.startsWith('a:'), license: ['MIT'], copyright: 'Copyright (c) A' },
      ],
    });
    assert.deepEqual(result.problems, []);
    assert.equal(result.entries[0].license, 'MIT');
    assert.equal(result.entries[0].copyright, 'Copyright (c) A');
  });
});

describe("prebuild'in package.json değişikliği", () => {
  // Dar dizi biçimi JSON.stringify'dan farklıdır: "birebir özgün metin" böyle sınanır.
  const BEFORE = `{
  "name": "x",
  "files": ["a", "b"],
  "scripts": {
    "android": "expo start --android",
    "ios": "expo start --ios",
    "test": "jest"
  }
}
`;
  const prebuilt = (extra = {}) => {
    const pkg = { ...JSON.parse(BEFORE), ...extra };
    pkg.scripts = { ...pkg.scripts, android: 'expo run:android', ios: 'expo run:ios' };
    return `${JSON.stringify(pkg, null, 2)}\n`;
  };

  /** Geçici uygulama klasöründe tarama; `onPrebuild(yol, sinyaller)` sahte prebuild'dir. */
  async function scan(onPrebuild) {
    const root = mkdtempSync(join(tmpdir(), 'kombin-prebuild-'));
    const path = join(root, 'package.json');
    const signals = new EventEmitter();
    const warnings = [];
    const labels = [];
    let error = null;
    try {
      writeFileSync(path, BEFORE);
      mkdirSync(join(root, 'android'));
      await gradleReport('rapor.json', false, {
        root,
        runCommand: async (_command, _args, _cwd, label) => {
          labels.push(label);
          if (label === 'expo prebuild') await onPrebuild(path, signals);
        },
        guard: { signals, warn: (line) => warnings.push(line) },
      }).catch((caught) => {
        error = caught;
      });
      const listeners = signals.eventNames().length;
      return { text: readFileSync(path, 'utf8'), labels, warnings, error, listeners };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('tek fark prebuildinki ise özgün metin birebir döner, Gradle koşar', async () => {
    const result = await scan((path) => writeFileSync(path, prebuilt()));
    assert.equal(result.error, null);
    assert.equal(result.text, BEFORE);
    assert.deepEqual(result.labels, ['expo prebuild', 'Gradle lisans raporu']);
    assert.deepEqual(result.warnings, []);
    assert.equal(result.listeners, 0);
  });

  it('prebuild hata verince de geri yazılır, asıl hata korunur', async () => {
    const result = await scan((path) => {
      writeFileSync(path, prebuilt());
      throw new Error('prebuild düştü');
    });
    assert.equal(result.text, BEFORE);
    assert.equal(result.error.message, 'prebuild düştü');
    assert.deepEqual(result.labels, ['expo prebuild']);
  });

  it('Ctrl+C: hemen geri yazılır, alt süreç sonra yazsa da düzelir, Gradle başlamaz', async () => {
    let afterSignal = '';
    const result = await scan((path, signals) => {
      writeFileSync(path, prebuilt());
      signals.emit('SIGINT');
      afterSignal = readFileSync(path, 'utf8');
      writeFileSync(path, prebuilt());
    });
    assert.equal(afterSignal, BEFORE);
    assert.equal(result.text, BEFORE);
    assert.ok(result.error instanceof InterruptedError);
    assert.equal(result.error.exitCode, 130);
    assert.deepEqual(result.labels, ['expo prebuild']);
    assert.equal(result.listeners, 0);
  });

  it('koşu sırasındaki düzenleme ezilmez, yalnız prebuild komutları geri alınır', async () => {
    const result = await scan((path) => writeFileSync(path, prebuilt({ version: '2.0.0' })));
    assert.deepEqual(JSON.parse(result.text), { ...JSON.parse(BEFORE), version: '2.0.0' });
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /koşu sırasında düzenlenmiş/);
  });

  it('yarım ya da boş kalan dosya koşudan önceki içerikle onarılır (K-1)', async () => {
    for (const broken of [prebuilt().slice(0, 40), '']) {
      const result = await scan((path) => {
        writeFileSync(path, broken);
        throw new Error('prebuild kesildi');
      });
      assert.equal(result.text, BEFORE);
      assert.equal(result.error.message, 'prebuild kesildi');
      assert.equal(result.warnings.length, 1);
      assert.match(result.warnings[0], /koşudan önceki içerik geri yazıldı/);
    }
  });

  it('prebuild izi yoksa ya da dosya koşudan önce de geçersizse dokunulmaz', () => {
    const edited = BEFORE.replace('"jest"', '"jest --ci"');
    assert.deepEqual(undoPrebuildScripts(BEFORE, edited), { status: 'untouched', text: edited });
    assert.deepEqual(undoPrebuildScripts('{ "name"', prebuilt()), {
      status: 'unreadable',
      text: prebuilt(),
    });
    // Komut koşudan önce de `expo run:android` ise prebuild'in değişikliği sayılmaz.
    const already = BEFORE.replace('expo start --android', 'expo run:android');
    assert.deepEqual(undoPrebuildScripts(already, prebuilt()), {
      status: 'restored',
      text: already,
    });
  });
});

describe('run(): gerçek alt süreç (K-3, K-4)', () => {
  const windows = process.platform === 'win32';
  let dir = '';
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'kombin run-')); // boşluklu yol: tırnaklama da sınanır
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const script = (name, source) => {
    const path = join(dir, name);
    writeFileSync(path, source);
    return path;
  };
  const failure = (name, source) =>
    run(process.execPath, [script(name, source)], dir, 'Deneme').then(
      () => assert.fail('hata bekleniyordu'),
      (error) => error,
    );

  it('başarı: argüman ve çalışma klasörü alt sürece geçer, sinyal dinleyicisi kalmaz', async () => {
    const listeners = process.listenerCount('SIGTERM');
    const path = script(
      'basari.cjs',
      "require('node:fs').writeFileSync('sonuc.txt', process.argv[2]);",
    );
    await run(process.execPath, [path, 'iki kelime'], dir, 'Deneme');
    assert.equal(readFileSync(join(dir, 'sonuc.txt'), 'utf8'), 'iki kelime');
    assert.equal(process.listenerCount('SIGTERM'), listeners);
  });

  it('hata kodu mesajda; olağan hatada exitCode boştur (betik 1 ile çıkar)', async () => {
    const error = await failure('hata.cjs', 'process.exit(3);');
    assert.equal(error.message, 'Deneme başarısız (çıkış 3).');
    assert.equal(error.exitCode, undefined);
  });

  it('sinyali yakalayıp 130 / 143 ile çıkan alt sürecin kodu korunur', async () => {
    for (const code of [130, 143]) {
      const error = await failure(`kod-${code}.cjs`, `process.exit(${code});`);
      assert.equal(error.exitCode, code);
    }
  });

  it('Windows: Ctrl+C çıkış kodu 130 olur', { skip: !windows }, async () => {
    const error = await failure('ctrl-c.cjs', 'process.exit(0xc000013a | 0);');
    assert.equal(error.exitCode, 130);
  });

  // Windows'ta POSIX sinyali yok: öldürülen süreç sinyal adı değil, düz çıkış kodu verir.
  it('POSIX: sinyalle ölen alt süreç 128 + sinyal numarası verir', { skip: windows }, async () => {
    for (const [signal, code] of [
      ['SIGINT', 130],
      ['SIGTERM', 143],
    ]) {
      const error = await failure(
        `${signal}.cjs`,
        `process.kill(process.pid, '${signal}'); setTimeout(() => {}, 10_000);`,
      );
      assert.equal(error.message, `Deneme başarısız (çıkış ${signal}).`);
      assert.equal(error.exitCode, code);
    }
  });

  it('POSIX: betiğe gelen SIGTERM alt sürece iletilir, kod 143', { skip: windows }, async () => {
    const child = script(
      'bekle.cjs',
      `process.on('SIGTERM', () => process.exit(0));
setTimeout(() => {}, 10_000);
console.log('HAZIR');`,
    );
    const scan = pathToFileURL(join(import.meta.dirname, 'scan-native-licenses.mjs')).href;
    const driver = script(
      'surucu.mjs',
      `import { run } from ${JSON.stringify(scan)};
run(process.execPath, [${JSON.stringify(child)}], ${JSON.stringify(dir)}, 'Deneme').then(
  () => process.exit(0),
  (error) => process.exit(error.exitCode ?? 1),
);`,
    );
    const running = spawn(process.execPath, [driver], { stdio: ['ignore', 'pipe', 'inherit'] });
    running.stdout.on('data', (chunk) => {
      if (String(chunk).includes('HAZIR')) running.kill('SIGTERM');
    });
    const code = await new Promise((done) => running.once('close', done));
    assert.equal(code, 143);
  });
});

/**
 * Betiğin kendisi geçici bir uygulama klasöründe koşar; `npx` ve `gradlew` sahte ama gerçek
 * süreçlerdir. Sahte süreç aldığı sinyalleri dosyaya yazar; test onlara bakar.
 */
describe('kesilme zinciri uçtan uca: sinyal, alt süreç, package.json, çıkış kodu', () => {
  const windows = process.platform === 'win32';
  const BEFORE =
    '{ "scripts": { "android": "expo start --android", "ios": "expo start --ios" } }\n';
  const FAKE = `
const { appendFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { FAKE_ROOT: root, FAKE_MODE: mode } = process.env;
const prebuild = () => {
  if (mode === 'gradle') return;
  const scripts = { android: 'expo run:android', ios: 'expo run:ios' };
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts }, null, 2));
};
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    appendFileSync(join(root, 'sinyaller.txt'), signal + ' ');
    if (stopping) return;
    stopping = true;
    // Kapanırken bir kez daha yazar: betik, alt süreç bittikten sonra da geri almalıdır.
    setTimeout(() => { prebuild(); process.exit(0); }, mode === 'yavas' ? 2500 : 50);
  });
}
prebuild();
if (mode === 'kod-130') process.exit(130);
setTimeout(() => process.exit(9), 15_000);
console.log('HAZIR');
`;

  /** `interrupt(süreç)` alt süreç hazır olunca bir kez çağrılır. */
  async function scan({ mode = '', args = [], interrupt = () => {}, detached = false }) {
    // Betik yalnız kendi gerçek yoluyla çağrılınca koşar (macOS'ta tmpdir sembolik bağdır).
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kombin-kesilme-')));
    let running = null;
    try {
      for (const name of ['scripts', 'bin', 'android']) mkdirSync(join(root, name));
      for (const name of [
        'scan-native-licenses.mjs',
        'native-licenses-lib.mjs',
        'build-licenses.mjs',
      ]) {
        copyFileSync(join(import.meta.dirname, name), join(root, 'scripts', name));
      }
      writeFileSync(join(root, 'package.json'), BEFORE);
      const fake = join(root, 'sahte.cjs');
      writeFileSync(fake, FAKE);
      if (windows) {
        const batch = `@"${process.execPath}" "${fake}"\r\n@exit /b %ERRORLEVEL%\r\n`;
        writeFileSync(join(root, 'bin', 'npx.cmd'), batch);
      } else {
        const shell = `#!/bin/sh\nexec "${process.execPath}" "${fake}"\n`;
        writeFileSync(join(root, 'bin', 'npx'), shell, { mode: 0o755 });
        writeFileSync(join(root, 'android', 'gradlew'), shell, { mode: 0o755 });
      }
      const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH');
      const script = join(root, 'scripts', 'scan-native-licenses.mjs');
      running = spawn(process.execPath, [script, ...args], {
        cwd: root,
        detached,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          [pathKey]: `${join(root, 'bin')}${delimiter}${process.env[pathKey]}`,
          FAKE_ROOT: root,
          FAKE_MODE: mode,
        },
      });
      let stdout = '';
      let stderr = '';
      let interrupted = false;
      running.stdout.on('data', (chunk) => {
        stdout += chunk;
        if (interrupted || !stdout.includes('HAZIR')) return;
        interrupted = true;
        interrupt(running);
      });
      running.stderr.on('data', (chunk) => (stderr += chunk));
      // 'close', borular kapanınca gelir: alt süreç de bitmiş demektir.
      const [code, signal] = await new Promise((done, reject) => {
        running.once('error', reject);
        running.once('close', (...result) => done(result));
      });
      const log = join(root, 'sinyaller.txt');
      return {
        code,
        signal,
        stdout,
        stderr,
        packageJson: readFileSync(join(root, 'package.json'), 'utf8'),
        received: existsSync(log) ? readFileSync(log, 'utf8').trim().split(' ') : [],
      };
    } finally {
      running?.kill('SIGKILL');
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('alt süreç 130 ile biterse package.json geri yazılır, betik 130 ile çıkar', async () => {
    const result = await scan({ mode: 'kod-130' });
    assert.equal(result.code, 130, result.stderr);
    assert.match(result.stderr, /expo prebuild başarısız \(çıkış 130\)/);
    assert.equal(result.packageJson, BEFORE);
    assert.doesNotMatch(result.stdout, /gradlew/);
  });

  // SIGHUP alt sürece SIGTERM olarak gider (npx SIGHUP'ı iletmeyebilir); çıkış kodu 129 kalır.
  for (const [name, forwarded, code] of [
    ['SIGINT', 'SIGINT', 130],
    ['SIGHUP', 'SIGTERM', 129],
    ['SIGTERM', 'SIGTERM', 143],
  ]) {
    const title = `POSIX: yalnız betiğe gelen ${name}, ${forwarded} olarak iletilir, kod ${code}`;
    it(title, { skip: windows }, async () => {
      const result = await scan({ interrupt: (running) => running.kill(name) });
      assert.deepEqual(result.received, [forwarded]);
      assert.deepEqual([result.code, result.signal], [code, null], result.stderr);
      assert.match(result.stderr, new RegExp(`Tarama kesildi \\(${name}\\)`));
      assert.equal(result.packageJson, BEFORE);
      assert.doesNotMatch(result.stdout, /gradlew/);
    });
  }

  it('POSIX: Gradle adımında da iletilir, kod 130', { skip: windows }, async () => {
    const result = await scan({
      mode: 'gradle',
      args: ['--skip-prebuild'],
      interrupt: (running) => running.kill('SIGINT'),
    });
    assert.deepEqual(result.received, ['SIGINT']);
    assert.deepEqual([result.code, result.signal], [130, null], result.stderr);
    assert.equal(result.packageJson, BEFORE);
  });

  // Uçbirimdeki Ctrl+C gibi: sinyal süreç grubunun tamamına gider.
  const ctrlC = (running) => process.kill(-running.pid, 'SIGINT');

  it('POSIX: Ctrl+C alt sürece ikinci kez gitmez', { skip: windows }, async () => {
    const result = await scan({ detached: true, interrupt: ctrlC });
    assert.deepEqual(result.received, ['SIGINT']);
    assert.deepEqual([result.code, result.signal], [130, null], result.stderr);
    assert.equal(result.packageJson, BEFORE);
  });

  it('POSIX: Ctrl+C sonrası yavaş kapanan alt süreç beklenir', { skip: windows }, async () => {
    const result = await scan({ mode: 'yavas', detached: true, interrupt: ctrlC });
    // Bekleme dolunca bir kez daha iletilir; sonuç değişmez.
    assert.deepEqual(result.received, ['SIGINT', 'SIGINT']);
    assert.deepEqual([result.code, result.signal], [130, null], result.stderr);
    assert.equal(result.packageJson, BEFORE);
  });
});

describe('dosya ve --check karşılaştırması', () => {
  const entry = (name, version, text = 'T') => ({
    name,
    version,
    license: 'MIT',
    copyright: 'Copyright (c) X',
    notice: '',
    text,
  });

  it('aynı metin bir kez yazılır; android dolu, ios taranmadı (null)', () => {
    const section = toSection([entry('a:b', '1'), entry('a:c', '2')]);
    assert.deepEqual(section.texts, ['T']);
    assert.deepEqual(
      section.components.map((row) => row.textId),
      [0, 0],
    );
    const json = JSON.parse(serializeNativeData({ android: section }));
    assert.equal(json.format, 1);
    assert.equal(json.ios, null);
    assert.equal(json.android.components.length, 2);
  });

  it('fark: eklenen, çıkan, değişen; hiç üretilmemiş bölüm uyuşmaz', () => {
    const before = toSection([entry('a:b', '1'), entry('a:c', '2')]);
    const after = toSection([entry('a:b', '1', 'yeni metin'), entry('a:d', '1')]);
    assert.deepEqual(diffSections(before, after), {
      same: false,
      added: ['a:d@1'],
      removed: ['a:c@2'],
      changed: ['a:b@1'],
    });
    assert.equal(
      diffSections(before, toSection([entry('a:b', '1'), entry('a:c', '2')])).same,
      true,
    );
    assert.equal(diffSections(null, toSection([])).same, false);
  });

  it('Windows cmd argüman tırnaklama: boşluklu yol bölünmez (K4)', () => {
    assert.equal(quoteForCmd('--no-daemon'), '--no-daemon');
    assert.equal(
      quoteForCmd('C:\\Users\\Ad Soyad\\app\\scripts\\native-licenses.init.gradle'),
      '"C:\\Users\\Ad Soyad\\app\\scripts\\native-licenses.init.gradle"',
    );
    assert.equal(
      quoteForCmd('-PkombinNativeReport=C:\\a b\\r.json'),
      '"-PkombinNativeReport=C:\\a b\\r.json"',
    );
    assert.equal(quoteForCmd('a"b c'), '"a""b c"');
  });

  it('iOS henüz desteklenmiyor uyarısı yayın öncesi işi söyler', () => {
    assert.match(IOS_NOT_SUPPORTED, /henüz desteklenmiyor/);
    assert.match(IOS_NOT_SUPPORTED, /S-255/);
  });
});
