import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGeminiArgs } from './gemini-acp-runner.ts';
import { opencodeHiddenSkillsConfig, opencodeReadOnlyConfig } from './private-mcp.ts';
import { createRunner, canEnforceReadOnly, readOnlyUnsupportedMessage } from './runner-factory.ts';
import { readOnlyEnv } from './read-only-env.ts';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('readOnlyEnv', () => {
  it('leaves gh with no login', () => {
    const env = readOnlyEnv();
    expect(env.GH_TOKEN).toBe('');
    expect(env.GITHUB_TOKEN).toBe('');
    expect(env.GH_CONFIG_DIR).toBeTruthy();
  });

  it('makes git fail to reach an ssh remote', () => {
    const repo = mkdtempSync(join(tmpdir(), 'cez-ro-'));
    dirs.push(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
    git('remote', 'add', 'origin', 'git@github.invalid:o/r.git');
    const push = spawnSync('git', ['push', 'origin', 'main'], { cwd: repo, env: { ...process.env, ...readOnlyEnv() }, encoding: 'utf8' });
    expect(push.status).not.toBe(0);
  });

  it('overrides an ssh command the user exported', () => {
    expect({ GIT_SSH_COMMAND: 'ssh -i key', ...readOnlyEnv() }.GIT_SSH_COMMAND).toBe('false');
  });
});

describe('opencodeReadOnlyConfig', () => {
  it('denies edits and the shell over whatever the host config granted', () => {
    const config = JSON.parse(opencodeReadOnlyConfig('{"mcp":{"a":1},"permission":{"bash":"allow"}}'));
    expect(config.permission).toEqual({ edit: 'deny', bash: 'deny' });
    expect(config.mcp).toEqual({ a: 1 });
  });

  it('denies inside every agent, so a repo agent cannot grant edit or bash back', () => {
    const config = JSON.parse(opencodeReadOnlyConfig('{"agent":{"build":{"model":"m","permission":{"bash":"allow"}},"mine":{"permission":{"edit":"allow"}}}}'));
    expect(config.agent.build).toEqual({ model: 'm', permission: { edit: 'deny', bash: 'deny' } });
    expect(config.agent.mine.permission).toEqual({ edit: 'deny', bash: 'deny' });
    expect(config.agent.plan.permission).toEqual({ edit: 'deny', bash: 'deny' });
  });

  it('still denies when the host value cannot be read', () => {
    expect(JSON.parse(opencodeReadOnlyConfig('not json')).permission.bash).toBe('deny');
  });
});

describe('opencodeHiddenSkillsConfig', () => {
  it("hides the manager's skills from a worker, keeping the host's own permissions and a read-only denial", () => {
    const host = opencodeReadOnlyConfig('{"permission":{"skill":{"*":"allow"}},"agent":{"mine":{"permission":{"skill":"allow"}}}}');
    const config = JSON.parse(opencodeHiddenSkillsConfig(['client-intake', 'escalate-to-client'], host));
    const denied = { 'client-intake': 'deny', 'escalate-to-client': 'deny' };
    expect(config.permission).toEqual({ edit: 'deny', bash: 'deny', skill: denied });
    // An agent's own permission outranks the top level, so each named agent carries the denial too.
    expect(config.agent.mine.permission).toEqual({ edit: 'deny', bash: 'deny', skill: denied });
    expect(config.agent.build.permission.skill).toEqual(denied);
    expect(JSON.parse(opencodeHiddenSkillsConfig(['client-intake'], '{"permission":{"skill":{"*":"ask"}}}')).permission.skill)
      .toEqual({ '*': 'ask', 'client-intake': 'deny' });
    expect(JSON.parse(opencodeHiddenSkillsConfig(['client-intake'], '{"permission":"allow"}')).permission)
      .toEqual({ '*': 'allow', skill: { 'client-intake': 'deny' } });
    expect(JSON.parse(opencodeHiddenSkillsConfig(['client-intake'], 'not json')).permission.skill).toEqual({ 'client-intake': 'deny' });
  });
});

describe('read-only on the newer backends', () => {
  it('puts Gemini in its asking mode, so the refusals hold', () => {
    expect(buildGeminiArgs({ enforceReadOnly: true })).toEqual(expect.arrayContaining(['--approval-mode', 'default']));
    expect(buildGeminiArgs({})).toEqual(expect.arrayContaining(['--approval-mode', 'yolo']));
  });

  it('allows read-only enforcement on antigravity', () => {
    expect(canEnforceReadOnly('antigravity')).toBe(true);
  });

  it.each(['kimi', 'omp'] as const)('refuses a read-only task on %s instead of running it unguarded', async (backend) => {
    const spec = { userPrompt: 'x', cwd: tmpdir(), enforceReadOnly: true };
    await expect(createRunner(backend).run(spec)).rejects.toThrow(readOnlyUnsupportedMessage(backend));
    expect(() => createRunner(backend).startSession(spec)).toThrow(readOnlyUnsupportedMessage(backend));
  });
});
