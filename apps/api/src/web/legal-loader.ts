// Yasal metin dosyalarının yüklenmesi ve HTML'e çevrilmesi (sözleşme 18.1; biçim: legal/README.md).
// Dosyalar açılışta bir kez okunur; sürüm ve yayın tarihi koddadır (`legal/documents.ts`).
import { readFileSync } from 'node:fs';
import { META_LEGAL_DOCUMENTS, type MetaLegalDocument } from '@kombin/contract';
import {
  LEGAL_DOCUMENT_FILES,
  LEGAL_DOCUMENT_PUBLISHED_ON,
  LEGAL_DOCUMENT_VERSIONS,
} from '../legal/documents.ts';
import { esc } from './html.ts';

export const DRAFT_MARKER = '<!-- TASLAK -->';
export const DRAFT_NOTICE =
  'Bu metin taslaktır; hukuki kontrolden geçmemiştir ve kesin metin yayınlanınca değişecektir.';

export interface LegalPage {
  document: MetaLegalDocument;
  title: string;
  version: number;
  /** `YYYY-MM-DD`. */
  publishedOn: string;
  draft: boolean;
  /** Doldurulmamış yer tutucular (`{{AD}}`). */
  unresolved: string[];
  /** `main` içeriği (başlık ve sürüm satırı dahil). */
  html: string;
}

export interface LegalLibrary {
  get(document: MetaLegalDocument): LegalPage;
  all(): readonly LegalPage[];
}

export interface LegalSubstitutions {
  supportEmail: string;
  domain: string;
}

const PLACEHOLDER = /\{\{([A-Z0-9_]+)\}\}/g;

function inline(text: string): string {
  // Önce kaçış, sonra yalnız `**kalın**`.
  return esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}

/** `25 Aralık 2026` biçimi (W-02 "Yayın tarihi"). */
export function formatTurkishDate(isoDay: string): string {
  const months = [
    'Ocak',
    'Şubat',
    'Mart',
    'Nisan',
    'Mayıs',
    'Haziran',
    'Temmuz',
    'Ağustos',
    'Eylül',
    'Ekim',
    'Kasım',
    'Aralık',
  ];
  const [y, m, d] = isoDay.split('-').map(Number);
  return `${d} ${months[(m ?? 1) - 1]} ${y}`;
}

/** Markdown alt kümesini (README) `main` içeriğine çevirir. */
export function renderLegalMarkdown(
  document: MetaLegalDocument,
  source: string,
  subs: LegalSubstitutions,
): LegalPage {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const draft = lines.some((l) => l.trim() === DRAFT_MARKER);
  const filled = (text: string) =>
    text.replace(PLACEHOLDER, (all, name: string) =>
      name === 'SUPPORT_EMAIL' ? subs.supportEmail : name === 'DOMAIN' ? subs.domain : all,
    );
  const unresolved = new Set<string>();
  for (const match of source.matchAll(PLACEHOLDER)) {
    if (match[1] !== 'SUPPORT_EMAIL' && match[1] !== 'DOMAIN') unresolved.add(match[1]!);
  }

  let title = '';
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push(`<p>${inline(filled(paragraph.join(' ')))}</p>`);
    if (list.length > 0) {
      blocks.push(`<ul>${list.map((li) => `<li>${inline(filled(li))}</li>`).join('')}</ul>`);
    }
    paragraph = [];
    list = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line === DRAFT_MARKER) continue;
    if (line === '') {
      flush();
    } else if (line.startsWith('## ')) {
      flush();
      blocks.push(`<h2>${inline(filled(line.slice(3)))}</h2>`);
    } else if (line.startsWith('# ')) {
      flush();
      if (!title) title = filled(line.slice(2));
    } else if (line.startsWith('- ')) {
      if (paragraph.length > 0) flush();
      list.push(line.slice(2));
    } else {
      if (list.length > 0) flush();
      paragraph.push(line);
    }
  }
  flush();
  if (!title) throw new Error(`Yasal metin başlıksız: ${LEGAL_DOCUMENT_FILES[document]}`);

  const version = LEGAL_DOCUMENT_VERSIONS[document];
  const publishedOn = LEGAL_DOCUMENT_PUBLISHED_ON[document];
  const html =
    `<h1>${esc(title)}</h1>` +
    `<p class="w-meta">Sürüm ${version} · Yayın tarihi: ${formatTurkishDate(publishedOn)}</p>` +
    (draft ? `<div class="w-box w-box-warn">${esc(DRAFT_NOTICE)}</div>` : '') +
    blocks.join('');
  return { document, title, version, publishedOn, draft, unresolved: [...unresolved], html };
}

/** Dosyaların klasörü: kaynakta `src/web/legal`, derlenmişte `dist/web/legal` (kopyalama betiği). */
export const LEGAL_DIR = new URL('./legal/', import.meta.url);

export function loadLegalLibrary(subs: LegalSubstitutions, dir: URL = LEGAL_DIR): LegalLibrary {
  const pages = new Map<MetaLegalDocument, LegalPage>();
  for (const document of META_LEGAL_DOCUMENTS) {
    const source = readFileSync(new URL(LEGAL_DOCUMENT_FILES[document], dir), 'utf8');
    pages.set(document, renderLegalMarkdown(document, source, subs));
  }
  return {
    get: (document) => pages.get(document)!,
    all: () => [...pages.values()],
  };
}
