// Beklenmeyen hataların log özeti (sözleşme 1.12: logda değer yok; K3 inceleme K2).
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { Prisma, prismaErrorKind } from '../src/db.ts';
import { errorLogFields, stackFrames } from '../src/errors.ts';
import { buildTestApp } from './helpers.ts';

describe('süreç hatası log özeti (server.ts / worker.ts)', () => {
  it('yalnız tür ve çerçeveler; mesaj ve ek alanlar yok', () => {
    const err = Object.assign(new Error('postgresql://kullanici:gizli@db/kombin'), {
      code: 'ECONNREFUSED',
      address: '10.0.0.5',
    });
    const fields = errorLogFields(err);
    expect(Object.keys(fields).sort()).toEqual(['frames', 'name']);
    expect(fields.name).toBe('Error');
    expect(JSON.stringify(fields)).not.toContain('gizli');
    expect(JSON.stringify(fields)).not.toContain('10.0.0.5');
    expect(errorLogFields('düz metin')).toEqual({ name: 'string', frames: [] });
  });
});

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(chunk.toString('utf8'));
      done();
    },
  });
  return { logger: { level: 'info', stream }, lines };
}

describe('beklenmeyen hata logu', () => {
  it('yığının mesaj satırları atılır, yalnız çerçeveler kalır', () => {
    const err = new Error('ayse@ornek.com\nikinci satır 482913');
    const frames = stackFrames(err.stack);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((f) => f.startsWith('at '))).toBe(true);
    expect(frames.join('\n')).not.toMatch(/ayse|482913/);
    expect(stackFrames(undefined)).toEqual([]);
  });

  it('Prisma doğrulama/bilinmeyen istek hatası yalnız sınıf adıyla özetlenir', () => {
    const validation = new Prisma.PrismaClientValidationError('Argument email: "ayse@ornek.com"', {
      clientVersion: 'test',
    });
    expect(prismaErrorKind(validation)).toBe('PrismaClientValidationError');
    const unknown = new Prisma.PrismaClientUnknownRequestError('değer 482913', {
      clientVersion: 'test',
    });
    expect(prismaErrorKind(unknown)).toBe('PrismaClientUnknownRequestError');
    expect(prismaErrorKind(new Error('x'))).toBeNull();
  });

  it('500 yanıtının log satırında hata mesajı ve Prisma argümanı yok', async () => {
    const { logger, lines } = captureLogger();
    app = await buildTestApp({
      logger,
      extend: (a) => {
        a.get('/api/v1/__boom', { config: { auth: 'none' } }, async () => {
          throw new Error('gizli-deger ayse@ornek.com');
        });
        a.get('/api/v1/__prisma', { config: { auth: 'none' } }, async () => {
          throw new Prisma.PrismaClientValidationError('Argument: "gizli-arguman"', {
            clientVersion: 'test',
          });
        });
      },
    });
    expect((await app.inject({ method: 'GET', url: '/api/v1/__boom' })).statusCode).toBe(500);
    expect((await app.inject({ method: 'GET', url: '/api/v1/__prisma' })).statusCode).toBe(500);
    const log = lines.join('');
    expect(log).toContain('Beklenmeyen hata');
    expect(log).toContain('PrismaClientValidationError');
    expect(log).not.toMatch(/gizli-deger|ayse@ornek\.com|gizli-arguman/);
  });
});
