---
name: manage-project
description: Coordinate an approved outcome across Cezar tasks, recover a plan after session changes, and leave evidence for the owner.
---

Use this guide from a Cezar manager turn. Check `cez-manager records --help` for command fields and `cez-manager task --help` for delivery options.

## Prepare and dispatch

Confirm the target, acceptance evidence, authorization and material choices together before the owner goes offline. Put the resulting decisions and prerequisites into a project plan when the work spans several tasks or turns. Check existing tasks and plan links before dispatch so a replacement session picks up current work.

List workflows and project skills. Choose the workflow whose capabilities and gates match the operation. Name the skill and its inputs in the task brief. For repeatable evidence collection and skill authoring, use a configured Mistral model through OpenCode when it supports the required workflow and tools. Keep the workflow, agent, model, selected skill and evidence with the linked task or plan.

## Advance and recover

Update the plan after each dispatch or evidence check. Independent steps with completed dependencies can proceed in parallel. Completing a task produces evidence for its linked step. Inspect that evidence before completing the step. Finish the plan explicitly after verifying the full acceptance criteria.

When a task waits, use its details to find the active request ID. Answer an eligible in-scope question with `task answer --question <request-id>`. Verify that work resumed. Route owner decisions through the existing approval or question card. Use `task say --skill <name>` for an additional procedure in the same scope. Changing the target or required privileges calls for a task with the appropriate workflow and an evidence handoff.

If a repeated procedure would benefit from a project skill, ask a worker to update the best existing skill or create a small one. Give it verified commands, trusted inputs, evidence to capture, recovery and cleanup. Rehearse it before making it the default. Keep release authorization and credentials in their existing workflow and vault.

## Report and hand off

Create a project note for a result or decision the owner should see, including its evidence and plan reference. When the owner sends `/ack-note <id>`, acknowledge using that message ID. Resolve the note after handling the remaining follow-up. Acknowledgement records that the owner read it, and resolution removes it from subsequent manager context.
