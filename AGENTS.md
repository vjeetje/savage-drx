# Savage DRX — High-Level User-Behavior QA Policy & Fast Testing Workflow

## Mandatory QA Policy (User-Directed)

1. **No Low-Level `REQ-xyz` Lock Files**:
   - Do **NOT** create or maintain low-level technical assertion registries (`qa_requirements.json` / `test_qa_requirements.py` / `REQ-xyz` checks on shader literals, internal variable names, or CSS constants).
2. **High-Level, User-Facing QA Tests Only**:
   - Write QA tests around end-to-end user goals and gameplay flows — e.g.:
     - *"I can connect to a multiplayer server"*
     - *"I can join a team as human"*
     - *"I can spectate"*
     - *"I can mine redstone"*
   - Keep assertions focused on observable user outcomes and behavior, not low-level implementation details.
3. **Check With the User Before Adding Any New QA / REQ Test**:
   - Before adding any new QA test file or requirement check, present the proposed **description/goal** and **each step to enforce** to the user and wait for explicit approval.
4. **Fast QA Speed Budget**:
   - Automated CLI QA (`/usr/bin/python3 tests/run_qa.py`, always using macOS `/usr/bin/python3` + JavaScriptCore `jsc`, never `/opt/homebrew/bin/node`) must stay fast (`< 60s` CLI target, `< 10m` ideal including live smoke checks) and pass 100%.
   - Always bind local servers only to `127.0.0.1` and keep CSP security intact (zero `.style.`, `innerHTML`, `outerHTML`, `eval`, `localStorage`).
