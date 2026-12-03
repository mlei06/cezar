import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../skills.ts';
import { managersDir } from '../paths.ts';

/**
 * Skills only managers see. Task agents read the machine's global skill folders, so a manager's
 * playbook kept there leaks into every task (one loaded it because its description matched the
 * task's job). These live in cezar's own `manager-skills/` (bundled) and `~/.cezar/manager-skills/`
 * (the user's, winning on a shared name), and are linked into each manager's working folder,
 * where Claude Code (`.claude/skills`) and Codex/OpenCode (`.agents/skills`) look.
 */
export const BUNDLED_MANAGER_SKILLS_DIR = fileURLToPath(new URL('../../manager-skills/', import.meta.url));
export const userManagerSkillsDir = (): string => join(managersDir(), '..', 'manager-skills');

const TARGETS = ['.claude/skills', '.agents/skills'] as const;

// These unmodified copies of release 947ac819 were installed into the user's override directory.
const previousBundles = new Map([
  ['manage-project', '17f6535eabad1c8041d7e58e268f8d586fff9e2b46d4d66e377184a045900c4b'],
  ['manage-harness', 'c18c5f5167618558740175182ec6a1a940831df747b154a57727a2e40b63234d'],
]);

/** Name → directory, user skills over bundled ones. @internal */
export function managerSkillSources(dirs: readonly string[] = [BUNDLED_MANAGER_SKILLS_DIR, userManagerSkillsDir()]): Map<string, string> {
  const found = new Map<string, string>();
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const skill = join(dir, name);
      const file = join(skill, 'SKILL.md');
      if (!existsSync(file)) continue;
      const previous = previousBundles.get(name);
      if (found.has(name) && previous && createHash('sha256').update(readFileSync(file)).digest('hex') === previous) continue;
      found.set(name, resolve(skill));
    }
  }
  return found;
}

/** Only the installed trigger reaches the standing instructions. The body is opened on demand. */
export function managerSkillIndex(sources: ReadonlyMap<string, string>, includePaths = false): string {
  const groups = new Map<string, string[]>();
  for (const [name, dir] of sources) {
    try {
      const { frontmatter } = parseFrontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8'));
      const description = frontmatter.description;
      if (typeof description !== 'string' || !description.trim()) continue;
      const parent = includePaths ? dirname(dir) : '';
      const group = groups.get(parent) ?? [];
      group.push(`- ${name}: ${description.trim().replace(/\s+/g, ' ')}`);
      groups.set(parent, group);
    } catch {
      // A missing override can be repaired without preventing the other skills from loading.
    }
  }
  const entries = [];
  for (const [parent, skills] of groups) {
    if (parent) entries.push(`Procedures at ${join(parent, '<name>', 'SKILL.md')}:`);
    entries.push(...skills);
  }
  return entries.join('\n');
}

/** Link every manager skill into `workdir`, replacing links cezar made that no longer match. */
export function provisionManagerSkills(workdir: string, sources: Map<string, string> = managerSkillSources()): string[] {
  const linked: string[] = [];
  for (const target of TARGETS) {
    const dir = join(workdir, target);
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      try {
        if (!lstatSync(path).isSymbolicLink()) continue;
        const to = resolve(dir, readlinkSync(path));
        // Only a link into a manager-skills folder is ours to replace or drop.
        if (/manager-skills/.test(to) && sources.get(name) !== to) rmSync(path, { force: true });
      } catch {
        // gone meanwhile
      }
    }
    for (const [name, source] of sources) {
      const path = join(dir, name);
      if (existsSync(path)) continue;
      try {
        symlinkSync(source, path, process.platform === 'win32' ? 'junction' : 'dir');
        linked.push(`${target}/${name}`);
      } catch {
        // a read-only workdir: the turn still runs without it
      }
    }
  }
  return linked;
}
