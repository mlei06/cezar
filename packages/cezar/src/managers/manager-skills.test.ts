import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { parseFrontmatter } from '../skills.ts';
import { BUNDLED_MANAGER_SKILLS_DIR, managerSkillSources, ownLink } from './manager-skills.ts';
import { MANAGER_FRAMING } from './prompts.ts';

const bundled = readdirSync(BUNDLED_MANAGER_SKILLS_DIR).sort();
const skill = (name: string) => parseFrontmatter(readFileSync(join(BUNDLED_MANAGER_SKILLS_DIR, name, 'SKILL.md'), 'utf8'));
let scratch: string | undefined;
afterEach(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); scratch = undefined; });

it('bundles the intake and escalation skills', () => {
  expect(bundled).toEqual(['client-intake', 'escalate-to-client', 'manage-harness', 'manage-project', 'recover-task', 'verify-task-result']);
});

it('every bundled skill opens with the framing', () => {
  for (const name of bundled) expect(skill(name).body.trimStart().startsWith(MANAGER_FRAMING), name).toBe(true);
});

it('every bundled description starts with the manager prefix', () => {
  for (const name of bundled) {
    const { frontmatter } = skill(name);
    expect(frontmatter.name, name).toBe(name);
    expect(String(frontmatter.description).startsWith("For this project's Cezar manager only: "), name).toBe(true);
  }
});

it('credits Firstmate for the escalation criteria', () => {
  expect(skill('escalate-to-client').body).toContain('23e5584714e6765cc223a1740d385d0e85f8ad8e');
});

it('resolve-task-question is not bundled and a user override still loads', () => {
  expect(managerSkillSources([BUNDLED_MANAGER_SKILLS_DIR]).has('resolve-task-question')).toBe(false);
  scratch = mkdtempSync(join(tmpdir(), 'cezar-manager-skills-'));
  mkdirSync(join(scratch, 'resolve-task-question'));
  writeFileSync(join(scratch, 'resolve-task-question', 'SKILL.md'), '---\nname: resolve-task-question\ndescription: Mine.\n---\nKeep asking.\n');
  expect(managerSkillSources([BUNDLED_MANAGER_SKILLS_DIR, scratch]).get('resolve-task-question')).toBe(join(scratch, 'resolve-task-question'));
});

it('manage-project teaches a numbered request ID for another task on a step', () => {
  expect(skill('manage-project').body).toContain('`<plan-id>.<step-id>.2`');
});

it("a link into another cezar install's bundled skills, or a dangling one, is still cezar's to replace", () => {
  scratch = mkdtempSync(join(tmpdir(), 'cezar-links-'));
  const install = join(scratch, 'old-install');
  mkdirSync(join(install, 'manager-skills', 'recover-task'), { recursive: true });
  writeFileSync(join(install, 'package.json'), JSON.stringify({ name: '@open-mercato/cezar' }));
  const team = join(scratch, 'team', 'manager-skills', 'recover-task');
  mkdirSync(team, { recursive: true });
  writeFileSync(join(scratch, 'team', 'package.json'), JSON.stringify({ name: 'team-skills' }));
  const link = (name: string, to: string) => { symlinkSync(to, join(scratch!, name), 'dir'); return join(scratch!, name); };
  expect(ownLink(link('old', join(install, 'manager-skills', 'recover-task')))).toBe(join(install, 'manager-skills', 'recover-task'));
  expect(ownLink(link('gone', join(scratch, 'removed', 'manager-skills', 'recover-task')))).toBeDefined();
  expect(ownLink(link('team-link', team))).toBeUndefined();
});
