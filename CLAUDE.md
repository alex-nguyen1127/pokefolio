# Shared rules for all agents
- The folder brain/ is the shared memory. Start at brain/index.md.
- Each feature has one slug, used for all its notes:
  brain/specs/<slug>-spec.md, brain/builds/<slug>-build.md,
  brain/tests/<slug>-test.md, brain/deploys/<slug>-deploy.md
- Link related notes with [[wikilinks]] so Obsidian can graph them.
- Never write passwords, keys or tokens into notes.

# Testing rules
Suites, commands and test patterns are in brain/project-notes.md. The
baseline is brain/test-baseline.md.
- After every code change, run the full existing test suite, plus lint and
  type checks, for regression testing.
- For every new feature or bug fix, write new tests that follow the structure,
  naming and helpers of the existing tests.
- Never delete, skip or weaken an existing test to make it pass. If a test
  needs to change because behavior changed on purpose, explain why and ask the
  user first.
- A change passes only if nothing that passed in the baseline now fails and
  the new tests pass.
- Commit only after it passes. Don't push without asking the user.

@AGENTS.md
