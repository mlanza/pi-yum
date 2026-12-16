/** Store user-provided context without requesting an agent turn. */
export default function tell(pi) {
  pi.registerCommand("tell", {
    description: "Add text to the session without waking the agent: /tell <text>",
    handler: async (args, ctx) => {
      if (!args.trim()) {
        if (ctx.hasUI) ctx.ui.notify("Usage: /tell <text>", "warning");
        return;
      }

      // Use a custom context message, not sendUserMessage (which starts a turn).
      // Preserve multiline text and whitespace supplied by Pi's command parser.
      pi.sendMessage({
        customType: "tell",
        content: args,
        display: true,
      }, { triggerTurn: false });
    },
  });
}
