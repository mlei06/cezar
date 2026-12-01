---
name: skill-creator
description: Write or improve a reusable Agent Skill for a verified project or shared procedure, then check discovery and a representative invocation.
---

# Create a skill

1. Locate the existing playbook or skill and agree on whether the procedure is project-specific or reusable across projects. Improve an existing owner when one covers the work.
2. Add one canonical folder named for the skill, with a `SKILL.md` containing `name` and a `description` that says when to use it. For a project use `.agents/skills/<name>/` in the task checkout. For shared distribution use the configured versioned team catalog. An authorized VM-wide installation uses `~/.agents/skills/<name>/`. Follow the release and review path for the selected scope.
3. Describe the verified inputs, prerequisites, steps, acceptance evidence, recovery and cleanup. Use relative paths for scripts and references and keep lengthy implementation detail in those files. Refer to credential names and required grants only. Keep project-specific addresses and infrastructure in the project skill or its runbook.
4. Check the skill is discoverable from the target checkout and then run one representative task with the selected skill. Where the same skill is intended for several runners, check discovery and invocation under each supported runner. Use Cezar's native provisioning for Claude or its existing project mirror when the skill must be discovered outside Cezar.
5. Report the canonical path, revision, verified invocation, and any environment assumptions.

The [OpenAI skill-creator](https://github.com/openai/skills/tree/main/skills/.system/skill-creator) is a reference for progressive disclosure and optional validation helpers.
