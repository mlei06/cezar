import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../skills.ts';
import { managersDir } from '../paths.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';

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
/** Claude shows plugin skills as `cezar-manager:<name>`. */
export const MANAGER_PLUGIN_NAME = 'cezar-manager';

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
export function managerSkillIndex(sources: ReadonlyMap<string, string>): string {
  const entries: string[] = [];
  for (const [name, dir] of sources) {
    try {
      const { frontmatter } = parseFrontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8'));
      const description = frontmatter.description;
      if (typeof description !== 'string' || !description.trim()) continue;
      entries.push(`- ${name}: ${description.trim().replace(/\s+/g, ' ')}`);
    } catch {
      // A missing override can be repaired without preventing the other skills from loading.
    }
  }
  return entries.join('\n');
}

/** The manager skills for one project: `manage-harness` only where the project keeps a harness. */
export function projectManagerSkills(root: string): Map<string, string> {
  const sources = managerSkillSources();
  if (!existsSync(join(root, '.ai/cezar/HARNESS'))) sources.delete('manage-harness');
  return sources;
}

/** Where a cezar-made skill link points, or undefined for anything else. @internal */
export const ownLink = (path: string): string | undefined => {
  try {
    if (!lstatSync(path).isSymbolicLink()) return undefined;
    const to = resolve(dirname(path), readlinkSync(path));
    // Only a link into cezar's own manager-skills folders is ours to replace or drop; a user's link elsewhere is theirs.
    if ([BUNDLED_MANAGER_SKILLS_DIR, userManagerSkillsDir()].some((dir) => {
      const inside = relative(resolve(dir), to);
      return inside !== '' && inside !== '..' && !inside.startsWith('..' + sep) && !isAbsolute(inside);
    })) return to;
    // A link from an earlier cezar install (another npx version, a removed checkout) must still be replaced on upgrade.
    const folder = dirname(to);
    if (basename(folder) !== 'manager-skills') return undefined;
    if (!existsSync(to)) return to;
    return JSON.parse(readFileSync(join(folder, '..', 'package.json'), 'utf8')).name === '@open-mercato/cezar' ? to : undefined;
  } catch {
    return undefined;
  }
};

/** Link every manager skill into `workdir`, replacing links cezar made that no longer match. */
export function provisionManagerSkills(
  workdir: string, sources: Map<string, string> = managerSkillSources(), targets: readonly string[] = TARGETS,
): string[] {
  const linked: string[] = [];
  for (const target of targets) {
    const dir = join(workdir, target);
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const to = ownLink(path);
      if (to !== undefined && sources.get(name) !== to) rmSync(path, { force: true });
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

/** Drop the manager skill links cezar made in `workdir`, leaving anything else. Returns their relative paths. */
export function unlinkManagerSkills(workdir: string): string[] {
  const removed: string[] = [];
  for (const target of TARGETS) {
    let names: string[];
    try {
      names = readdirSync(join(workdir, target));
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(workdir, target, name);
      if (ownLink(path) === undefined) continue;
      rmSync(path, { force: true });
      removed.push(`${target}/${name}`);
    }
  }
  return removed;
}

/**
 * A session-only Claude plugin (`claude --plugin-dir`) holding the manager skills. Claude loads a project's
 * `.claude/skills` even from a worker worktree below it, so a Claude manager gets its skills this way instead.
 */
export function writeManagerSkillPlugin(dir: string, sources: ReadonlyMap<string, string>): void {
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true });
  atomicWriteJsonSync(join(dir, '.claude-plugin', 'plugin.json'), { name: MANAGER_PLUGIN_NAME, description: 'Skills for this Cezar manager session.' });
  const skills = join(dir, 'skills');
  // Every entry here is ours, so a fresh set of links is simpler than reconciling the old one.
  rmSync(skills, { recursive: true, force: true });
  mkdirSync(skills);
  for (const [name, source] of sources) symlinkSync(source, join(skills, name), process.platform === 'win32' ? 'junction' : 'dir');
}
