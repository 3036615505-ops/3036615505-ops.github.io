#!/usr/bin/env node
/**
 * tools/apply-character-text.mjs — 星图人物文字补丁 → 人物页源数据
 *
 * 读取 atlas/data/character-text.json，把人物页支持的字段写进
 * js/characters-data.js，然后重新生成同学录与每个人详细页。
 *
 * 为什么需要这一步：星图工作台的人物文字默认只覆盖星图/读者页；
 * 人物页仍读 js/characters-data.js。点「同步到人物页」就是执行本脚本。
 *
 * 注意：js/characters-data.js 的上游是飞书；下次 sync-characters 会覆盖。
 * 本脚本保留 atlas/data/character-text.json 补丁，可再次同步。
 *
 * 用法：
 *   node tools/apply-character-text.mjs            # 预览
 *   node tools/apply-character-text.mjs --write    # 写源数据
 *   node tools/apply-character-text.mjs --write --gen  # 写源并生成页面
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_JS = path.join(ROOT, 'js', 'characters-data.js');
const OVERLAY = path.join(ROOT, 'atlas', 'data', 'character-text.json');
const write = process.argv.includes('--write');
const gen = process.argv.includes('--gen');

const FIELD_ORDER = ['slug', 'name', 'group', 'primary', 'initial', 'portrait', 'role', 'tags', 'quote', 'desc', 'birthday', 'traits', 'bio'];
const GROUP_ORDER = ['xinlei', 'qingzhi', 'qiaomu'];
const GROUP_LABEL = { xinlei: '新叶', qingzhi: '青枝', qiaomu: '乔木' };
const FIELD_MAP = {
  name: 'name',
  group: 'group',
  role: 'role',
  summary: 'desc',
  quote: 'quote',
  birthday: 'birthday',
  tags: 'tags',
  traits: 'traits',
  bio: 'bio'
};

function q(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function serializeEntry(character) {
  const fields = [];
  FIELD_ORDER.forEach((key) => {
    const value = character[key];
    if (key === 'primary') {
      if (value === true) fields.push('    primary: true');
      return;
    }
    if (key === 'bio') {
      const bio = Array.isArray(value) ? value : [];
      fields.push('    bio: [\n' + bio.map(paragraph => '      ' + q(paragraph)).join(',\n') + '\n    ]');
      return;
    }
    if (value === undefined || value === null || value === '') return;
    if (Array.isArray(value)) {
      fields.push('    ' + key + ': [' + value.map(q).join(', ') + ']');
      return;
    }
    fields.push('    ' + key + ': ' + q(value));
  });
  return '  {\n' + fields.join(',\n') + '\n  }';
}

function serializeFile(entries, original) {
  const arrayStart = original.indexOf('var CHARACTERS = [');
  if (arrayStart < 0) throw new Error('characters-data.js 里找不到 CHARACTERS 数组');
  const open = original.indexOf('[', arrayStart);
  const close = original.indexOf('\n];', open);
  if (open < 0 || close < 0) throw new Error('CHARACTERS 数组没有正常结束');
  const head = original.slice(0, open + 1) + '\n';
  const tail = original.slice(close);
  const blocks = [];
  let currentGroup = null;
  let bucket = [];
  const flush = () => {
    if (!bucket.length) return;
    blocks.push('  /* ===== ' + (GROUP_LABEL[currentGroup] || currentGroup) + ' ===== */\n' +
      bucket.map(serializeEntry).join(',\n'));
    bucket = [];
  };
  entries.forEach((character) => {
    if (character.group !== currentGroup) {
      flush();
      currentGroup = character.group;
    }
    bucket.push(character);
  });
  flush();
  return head + blocks.join(',\n\n') + '\n' + tail;
}

function readCharacters(source) {
  const start = source.indexOf('var CHARACTERS = [');
  if (start < 0) throw new Error('characters-data.js 里找不到 CHARACTERS 数组');
  const open = source.indexOf('[', start);
  const end = source.indexOf('\n];', open);
  if (end < 0) throw new Error('CHARACTERS 数组没有正常结束');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext('result = ' + source.slice(open, end + 2), sandbox);
  if (!Array.isArray(sandbox.result)) throw new Error('CHARACTERS 不是数组');
  return sandbox.result;
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const overlay = readJson(OVERLAY, { characters: {} });
const patches = overlay.characters || {};
if (!Object.keys(patches).length) {
  console.log('· character-text.json 没有人物文字改动，无需同步。');
  process.exit(0);
}

const source = fs.readFileSync(DATA_JS, 'utf8');
const characters = readCharacters(source);
const bySlug = new Map(characters.map(character => [character.slug, character]));
const changes = [];

Object.entries(patches).forEach(([slug, patch]) => {
  const character = bySlug.get(slug);
  if (!character) {
    console.warn(`⚠ 跳过 ${slug}：人物页数据源里没有这个人`);
    return;
  }
  Object.entries(FIELD_MAP).forEach(([from, to]) => {
    if (!(from in patch)) return;
    const value = patch[from];
    if (from === 'name' && (!value || !String(value).trim())) return;
    if (from === 'group' && !GROUP_ORDER.includes(value)) return;
    if (JSON.stringify(character[to]) === JSON.stringify(value)) return;
    changes.push(`${character.name || slug}.${to}: ${JSON.stringify(character[to])} → ${JSON.stringify(value)}`);
    character[to] = value;
  });
});

if (!changes.length) {
  console.log('· 人物页数据已经是同步状态，没有需要改的字段。');
  process.exit(0);
}

changes.forEach(line => console.log('  ' + line));
const ordered = characters
  .map((character, index) => ({ character, index }))
  .sort((a, b) => {
    const ga = GROUP_ORDER.indexOf(a.character.group);
    const gb = GROUP_ORDER.indexOf(b.character.group);
    return (ga < 0 ? 99 : ga) - (gb < 0 ? 99 : gb) || a.index - b.index;
  })
  .map(item => item.character);
const nextSource = serializeFile(ordered, source);

if (!write) {
  console.log('\n预览模式：加 --write 才会写入 js/characters-data.js。');
  process.exit(0);
}

fs.writeFileSync(DATA_JS, nextSource);
console.log('✓ 已写入 js/characters-data.js');

if (gen) {
  console.log('→ 重新生成同学录与人物页…');
  const result = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'make-characters.mjs')], {
    cwd: ROOT,
    stdio: 'inherit'
  });
  if (result.status !== 0) {
    console.error('✗ 人物页生成失败；源数据已写入，可手动重跑 node tools/make-characters.mjs');
    process.exit(result.status || 1);
  }
  console.log('✓ 人物页已同步');
}
