#!/usr/bin/env node
/**
 * 生成合成 Ground Truth 对照样本 fixture：fixtures/ground-truth/synthetic.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSyntheticFixture } from '../src/eval/synthetic-samples.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const outPath = path.resolve(process.argv[2] || path.join(ROOT, 'fixtures', 'ground-truth', 'synthetic.json'));
const fixture = buildSyntheticFixture();
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(fixture, null, 1)}\n`, 'utf8');
process.stdout.write(`${JSON.stringify({ ok: true, samples: fixture.samples.length, out: path.relative(ROOT, outPath) })}\n`);
