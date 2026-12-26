/** Quotes a value for a POSIX shell. Paths can contain spaces. */
export const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The commands to work with a sandbox. The dashboard only shows them, you run them in your own terminal. */
export function sandboxGuide(name: string, projectPath: string) {
  const steps = [
    {
      title: "Work with the agent",
      text: "Opens the agent in the sandbox and starts the sandbox if it is stopped. The sandbox and its files stay when you leave.",
      command: `sbx run --name ${quote(name)}`,
    },
    {
      title: "Open a shell in the sandbox",
      text: "For builds, tests or git, in the same environment the agent uses.",
      command: `sbx exec -it ${quote(name)} bash`,
    },
  ];
  if (projectPath) {
    steps.push({
      title: "Open the project in IntelliJ",
      text: "The folder is on this computer and shared with the sandbox, so both sides see changes right away. Needs IntelliJ's command line launcher.",
      command: `idea ${quote(projectPath)}`,
    });
  }
  return steps;
}
