# SoundGig Studio — GitHub Copilot entry point

Before any implementation, bug fix, refactor, investigation, or release work, read `docs/LLM_PROJECT_GUIDE.md` in full. It is the canonical project knowledge base shared by all agents and tools.

Also follow the root `AGENTS.md` for the non-negotiable rules — including the **Patch & FX Sync Contract** (`AGENTS.md` #10 / `docs/LLM_PROJECT_GUIDE.md` §5.1) whenever touching patch, FX, Rig, Split, Setlist, User Bank, IPC, JNI, or Oboe code. Do not change gain mapping / shared 3.4 gain, limiter or soft-clip behavior, signing material, or published release assets without explicit owner approval. Keep `untracked/` local and private.

For implementation tasks, read `.opencode/skills/soundgig-implementation/SKILL.md` (and `references/audio-symptom-evidence.md` for audio symptoms); for Studio UI, HUD, CSS, or touch-keyboard work, also read `.opencode/skills/soundgig-studio-ui/SKILL.md`.
