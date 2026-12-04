// Automatic baton lifecycle. Session replacement remains in the /baton command.
export function installIdleBaton(pi, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  for (const [name, description, defaultValue] of [
    ['baton-idle', 'Idle seconds before checking automatic baton thresholds (default 30)', '30'],
    ['baton-percent', 'Automatically baton when context percentage exceeds this value', undefined],
    ['baton-tokens', 'Automatically baton when context tokens exceed this value', undefined],
  ]) pi.registerFlag(name, { type: 'string', description, ...(defaultValue === undefined ? {} : { default: defaultValue }) });

  let ctx, timer, unsubscribe, armed = false, phase = 'idle', generation = 0;
  let idleSeconds = 30, percent, tokens, summary, summaryFailed = false, disabled = false;
  function disable(context = ctx) {
    ctx = context;
    const summarizing = phase === 'summary';
    cancel();
    if (!disabled) {
      disabled = true;
      pi.appendEntry('baton-idle-disabled', { sessionId: ctx.sessionManager.getSessionId() });
      ctx.ui.notify('Automatic baton disabled for the remainder of this session.', 'info');
    }
    if (summarizing) ctx.abort();
  }
  function clear() { if (timer !== undefined) clearTimer(timer); timer = undefined; }
  function cancel() {
    clear(); generation++; armed = false; phase = 'idle'; summary = undefined;
  }
  function cancelWithNotice() {
    const active = armed || phase !== 'idle';
    cancel();
    if (active) ctx?.ui.notify('Automatic baton cancelled.', 'info');
  }
  function numberFlag(name, fallback) {
    const value = pi.getFlag(name);
    if (value === undefined || value === '') return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} must be a positive number`);
    return n;
  }
  function ready() {
    return ctx && ctx.isIdle() && !ctx.hasPendingMessages() &&
      !ctx.ui.getEditorText?.().trim();
  }
  function schedule() {
    clear();
    if (!armed || phase !== 'idle' || (percent === undefined && tokens === undefined)) return;
    timer = setTimer(check, idleSeconds * 1000);
    timer?.unref?.();
  }
  function exceeded() {
    const usage = ctx.getContextUsage();
    return usage && ((percent !== undefined && usage.percent !== null && usage.percent > percent) ||
      (tokens !== undefined && usage.tokens !== null && usage.tokens > tokens));
  }
  function check() {
    timer = undefined;
    if (!armed || !ready() || !exceeded()) { schedule(); return; }
    phase = 'warning';
    ctx.ui.notify('Passing baton in 10 seconds.  Press Esc to cancel, /baton:disable to disable.', 'warning');
    const current = generation;
    timer = setTimer(() => {
      timer = undefined;
      if (current !== generation || !armed) return;
      if (!ready() || !exceeded()) { phase = 'idle'; schedule(); return; }
      phase = 'summary'; summary = undefined; summaryFailed = false;
      pi.sendUserMessage('Prepare an automatic baton handoff. Produce exactly one self-contained textual reply summarizing what was done and decided, the current state, where work stopped, outstanding next steps, and relevant files and test results. Do not call tools or perform more work. This reply will remain visible in this session history and will be carried into a fresh session.');
    }, 10000);
    timer?.unref?.();
  }
  pi.on('session_start', (_event, context) => {
    cancel(); ctx = context;
    disabled = context.sessionManager.getEntries().some(entry =>
      entry.type === 'custom' && entry.customType === 'baton-idle-disabled' &&
      entry.data?.sessionId === context.sessionManager.getSessionId());
    try {
      idleSeconds = numberFlag('baton-idle', 30);
      percent = numberFlag('baton-percent'); tokens = numberFlag('baton-tokens');
    } catch (error) { percent = tokens = undefined; ctx.ui.notify(error.message, 'error'); }
    if (!disabled && (percent !== undefined || tokens !== undefined)) {
      const triggers = [
        percent === undefined ? undefined : `> ${percent}%`,
        tokens === undefined ? undefined : `> ${tokens} tokens`,
      ].filter(Boolean).join(' or ');
      ctx.ui.notify(`⚠️ Baton will pass automatically after about ${idleSeconds} seconds of idleness if context ${triggers}.`, 'info');
    }
    // No watching until an actual human prompt. Raw typing cancels a grace period;
    // only a submitted human input event rearms it.
    unsubscribe = ctx.ui.onTerminalInput?.(data => {
      if (data === '\x1b' || phase === 'warning') {
        const summarizing = phase === 'summary';
        cancelWithNotice();
        if (summarizing) ctx.abort();
      } else if (phase === 'idle' && armed) schedule();
      return undefined;
    });
  });
  pi.on('session_shutdown', () => { cancel(); unsubscribe?.(); unsubscribe = undefined; ctx = undefined; });
  pi.on('input', (event, context) => {
    if (event.source === 'extension') return;
    cancel(); ctx = context; armed = !disabled && (percent !== undefined || tokens !== undefined);
  });
  pi.on('agent_start', () => { clear(); if (phase === 'warning') cancel(); });
  pi.on('tool_call', () => {
    if (phase === 'summary') { summaryFailed = true; return { block: true, reason: 'Automatic baton requires a summary-only reply.', terminate: true }; }
  });
  pi.on('message_end', event => {
    if (phase !== 'summary' || event.message.role !== 'assistant') return;
    const message = event.message;
    const text = typeof message.content === 'string' ? message.content.trim() :
      message.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    if (message.stopReason !== 'stop' || !text) summaryFailed = true;
    else summary = text;
  });
  pi.on('agent_settled', (event, context) => {
    ctx = context;
    if (event.aborted) { cancelWithNotice(); return; }
    if (phase === 'summary') {
      const pass = summary && !summaryFailed && ready();
      cancel();
      if (pass) pi.sendUserMessage('/baton --submit Continue from this handoff. Resume any outstanding work; if nothing remains or human input is required, briefly report the status and wait.', { expandPromptTemplates: true });
      return;
    }
    schedule();
  });
  return { disable };
}
