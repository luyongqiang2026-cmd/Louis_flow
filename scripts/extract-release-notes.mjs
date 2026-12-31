#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 提取指定版本的更新说明与 Bug 修复记录，
 * 附加跨平台安装包指引；在 GitHub Actions 中自动写入 GITHUB_OUTPUT。
 */
import fs from 'node:fs';
import { execSync } from 'node:child_process';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const ver = (process.argv[2] || pkg.version || '').replace(/^v/, '');

function extractSection(version) {
  if (!fs.existsSync('CHANGELOG.md')) return '';
  const lines = fs.readFileSync('CHANGELOG.md', 'utf8').replace(/\r\n/g, '\n').split('\n');
  const headerRe = new RegExp(`^##\\s+\\[v?${version.replace(/\./g, '\\.')}\\]`);
  const start = lines.findIndex((l) => headerRe.test(l));
  if (start === -1) return '';
  const out = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+\[/.test(lines[i])) break;
    out.push(lines[i]);
  }
  while (
    out.length > 0 &&
    (out[out.length - 1].trim() === '' || out[out.length - 1].trim() === '---')
  ) {
    out.pop();
  }
  return out.join('\n').trim();
}

let section = extractSection(ver);
if (!section) {
  try {
    const prevTag = execSync('git describe --tags --abbrev=0 HEAD^ 2>/dev/null || true', {
      encoding: 'utf8',
    }).trim();
    const range = prevTag ? `${prevTag}..HEAD` : '-n 15';
    const commits = execSync(`git log ${range} --pretty=format:"- %s (%h)"`, {
      encoding: 'utf8',
    }).trim();
    if (commits) {
      section = `### 更新记录\n${commits}`;
    }
  } catch {
    // 忽略 git 回退异常
  }
}

const footer = [
  '---',
  '',
  '## 📦 跨平台安装包说明',
  `- **Windows (x64)**：\`LouisFlow_${ver}_x64-setup.exe\`（NSIS 推荐）与 \`.msi\``,
  `- **macOS (Apple Silicon M1–M4)**：\`LouisFlow_${ver}_aarch64.dmg\``,
  `- **macOS (Intel)**：\`LouisFlow_${ver}_x64.dmg\``,
  '- **Linux (x64)**：`.AppImage` / `.deb`',
  '',
  '## 💡 首次打开提示',
  '- **Windows**：如出现 SmartScreen 提示，点击「更多信息 -> 仍要运行」。',
  '- **macOS**：由于未签名公证，首次打开若提示“已损坏/无法验证开发者”，请在终端运行：',
  '  `xattr -cr /Applications/LouisFlow.app`',
].join('\n');

const body =
  (section
    ? `${section}\n\n`
    : `LouisFlow v${ver} 跨平台自动构建发布（Windows / macOS / Linux）。\n\n`) + footer;

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `body<<LOUISFLOW_NOTES_EOF\n${body}\nLOUISFLOW_NOTES_EOF\n`
  );
} else {
  process.stdout.write(`${body}\n`);
}
