// The skill file holds the business rules and mapping notes for Claude (written by another team); the code has no mapping tables.
// Format: markdown with sections "## all", "## kind: <source kind>" and "## state: <ST>". Text before the first "##" (the title and
// banner) is not sent. Other .md files linked from SKILL.md (relative links) are loaded too. The hash of all files is logged on
// every run, so each payload can be traced to a version of the rules.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface Skill {
  path: string;
  /** SHA-256 of every loaded file, in order. */
  hash: string;
  files: string[];
  /** The sections that apply to a source: all, its kind and its state. */
  textFor(kind: string, stateCode: string): string;
}

interface Section {
  heading: string;
  body: string;
}

function sectionsOf(markdown: string): Section[] {
  const out: Section[] = [];
  let current: Section | null = null;
  for (const line of markdown.split('\n')) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h && !line.startsWith('###')) {
      current = { heading: h[1]!.toLowerCase(), body: '' };
      out.push(current);
    } else if (current) {
      current.body += `${line}\n`;
    }
  }
  return out;
}

export async function loadSkill(skillPath: string): Promise<Skill> {
  const main = resolve(skillPath);
  const texts: { file: string; text: string }[] = [];
  const queue = [main];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (err) {
      throw new Error(`Skill file not found: ${file} (set SKILL_PATH)`, { cause: err });
    }
    texts.push({ file, text });
    for (const m of text.matchAll(/\]\(([^)#\s]+\.md)\)/g)) queue.push(resolve(dirname(file), m[1]!));
  }
  const hash = createHash('sha256').update(texts.map((t) => `${t.file}\n${t.text}`).join('\n--\n')).digest('hex');
  const sections = texts.flatMap((t) => sectionsOf(t.text));
  return {
    path: main,
    hash,
    files: texts.map((t) => t.file),
    textFor(kind, stateCode) {
      const wanted = new Set(['all', `kind: ${kind.toLowerCase()}`, `state: ${stateCode.trim().toLowerCase()}`]);
      return sections.filter((s) => wanted.has(s.heading)).map((s) => `### ${s.heading}\n${s.body.trim()}`).join('\n\n');
    },
  };
}
