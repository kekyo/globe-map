// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

import {
  buildCandidateVariables,
  outputErrors,
  runScriptOnceToText,
} from 'funcity';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const banner = (await readFile('.prettierbanner', 'utf8')).trimEnd();
const layoutSource = 'scripts/layout.fc';
const layoutTemplate = await readFile(layoutSource, 'utf8');
for (const [path, target] of [
  ['native/layout.h', 'c'],
  ['src/layout.ts', 'typescript'],
]) {
  const logs = [];
  const contents = await runScriptOnceToText(layoutTemplate, {
    sourceId: layoutSource,
    variables: buildCandidateVariables({ target, banner }),
    logs,
  });
  if (!contents || logs.length) {
    outputErrors(logs);
    throw new Error(`Failed to generate ${path}.`);
  }
  await writeFile(path, contents);
}

await mkdir('wasm', { recursive: true });
const template = await readFile('scripts/assets.fc', 'utf8');
for (const [extension, prefix, base] of [
  ['mjs', 'export const ', 'import.meta.url'],
  ['cjs', 'exports.', "require('node:url').pathToFileURL(__filename)"],
]) {
  const output = await runScriptOnceToText(template, {
    sourceId: 'scripts/assets.fc',
    variables: buildCandidateVariables({ banner, extension, prefix, base }),
  });
  if (!output) throw new Error('Asset module generation failed.');
  await writeFile(`wasm/assets.${extension}`, output);
}
