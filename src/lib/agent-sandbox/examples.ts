// Copied from javamark-agent-sandbox (kits/examples/*/sbxenv.yaml, commit 9f132cf), Copyright 2026 Mark Göricke.
// Licensed under the Apache License 2.0, see LICENSE and NOTICE.md in src/lib/agent-sandbox.
// Changes: this header, the labels, the summaries and the TypeScript around the unchanged files.

export const envExamples: { id: string; label: string; about: string; content: string }[] = [
  {
    id: "maven",
    label: "Java, Maven",
    about: "JDK 21 and Maven",
    content: `# Claude Code with JDK 21 and Maven. Copy this file into your project folder.
schemaVersion: "1"
name: my-maven-app
agent: claude
workspace: .
kits:
  - git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/java
`,
  },
  {
    id: "gradle",
    label: "Java, Gradle",
    about: "JDK 25, Gradle, port 8080, 8 GB of memory",
    content: `# Codex with JDK 25 and Gradle, a published port and more memory. Copy this file into your project folder.
schemaVersion: "1"
name: my-gradle-app
agent: codex
workspace: .
kits:
  - source: git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/java
    args:
      jdk: "25"
      gradle: "true"
ports:
  - sandbox: 8080
    host: 8080
sandboxOptions:
  memory: 8g
`,
  },
  {
    id: "node",
    label: "Node.js",
    about: "Node.js 24, port 3000",
    content: `# Claude Code with Node.js 24 and a published port for the dev server. Copy this file into your project folder.
schemaVersion: "1"
name: my-node-app
agent: claude
workspace: .
kits:
  - source: git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/node
    args:
      version: "24"
ports:
  - sandbox: 3000
    host: 3000
`,
  },
  {
    id: "python",
    label: "Python",
    about: "Python 3.13 and uv",
    content: `# Claude Code with Python 3.13 and uv. Copy this file into your project folder.
schemaVersion: "1"
name: my-python-app
agent: claude
workspace: .
kits:
  - source: git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/python
    args:
      version: "3.13"
env:
  # Keeps uv's environment in the sandbox, so it does not replace a .venv made on your Mac.
  UV_PROJECT_ENVIRONMENT: /home/agent/.venv
`,
  },
  {
    id: "go",
    label: "Go",
    about: "The latest Go",
    content: `# Claude Code with the latest Go release. Copy this file into your project folder.
schemaVersion: "1"
name: my-go-app
agent: claude
workspace: .
kits:
  - git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/go
`,
  },
  {
    id: "rust",
    label: "Rust",
    about: "The latest stable Rust, 8 GB of memory",
    content: `# Claude Code with the latest stable Rust and more memory. Copy this file into your project folder.
schemaVersion: "1"
name: my-rust-app
agent: claude
workspace: .
kits:
  - git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/rust
env:
  # Keeps build output in the sandbox, separate from the target folder of builds on your Mac.
  CARGO_TARGET_DIR: /home/agent/target
sandboxOptions:
  memory: 8g
`,
  },
  {
    id: "guarded",
    label: "Guarded",
    about: "Java with honeytoken, undo, quality gate and house rules. Runs a report script on this computer when you remove the sandbox",
    content: `# Claude Code with Java, a honeytoken tripwire, automatic undo snapshots, a quality gate and your house rules.
# When the sandbox is removed with \`sbx env rm\`, the egress diary sums up which hosts it contacted.
# Assumes this repository is cloned to ~/javamark-agent-sandbox. Copy this file into your project folder.
schemaVersion: "1"
name: my-guarded-app
agent: claude
workspace: .
kits:
  - git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/java
  - git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/honeytoken
  - git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/undo
  - source: git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/quality-gate
    args:
      check: mvn -q -B verify
      mutation: mvn -q -B org.pitest:pitest-maven:mutationCoverage
  - source: git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/house-rules
    args:
      extra: Write code, comments and commit messages in English.
lifecycle:
  preRemove:
    - name: Egress diary
      command: python3 ~/javamark-agent-sandbox/tools/egress-diary/egress-diary.py "$SBX_SANDBOX_NAME" --suggest
`,
  },
  {
    id: "offline",
    label: "Offline",
    about: "Java, dependencies downloaded up front, no package registries afterwards",
    content: `# Claude Code with Java. Maven downloads the project's dependencies when the sandbox is created; after that the agent
# cannot reach Maven Central, GitHub or any other package source. Keep the offline kit last, so it runs after the
# kits that install the tools. Copy this file into your project folder.
schemaVersion: "1"
name: my-offline-app
agent: claude
workspace: .
kits:
  - git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/java
  - git+https://github.com/mgoericke/javamark-agent-sandbox.git#ref=main&dir=kits/offline
`,
  },
  {
    id: "team",
    label: "Team registry",
    about: "A kit from your own registry, Maven with your own repository",
    content: `# For teams: the kit comes from your own registry, Maven uses your own repository.
# Replace ghcr.io/my-org and nexus.example.com. Copy this file into your project folder.
schemaVersion: "1"
name: my-team-app
agent: claude
workspace: .
kits:
  - source: ghcr.io/my-org/java:1.0
    args:
      mavenMirror: https://nexus.example.com/repository/maven-public/
`,
  },
];
