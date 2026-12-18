// Automatic baton lifecycle. Session replacement remains in the /baton command.
export function installIdleBaton(pi, { config = { idle: 30, warn: { enabled: true }, interrupt: { enabled: true } }, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {

  let ctx, timer, unsubscribe, armed = false, phase = 'idle', generation = 0;
  let idleSeconds = 30, percent, tokens, hardPercent, hardTokens, summary, summaryFailed = false, disabled = false, warnAnnounced = false;
  function setDisabled(context = ctx, value) {
    ctx = context;
    const summarizing = phase === 'summary';
    cancel();
    if (disabled === value) return;
    disabled = value;
    pi.appendEntry(value ? 'baton-idle-disabled' : 'baton-idle-enabled', { sessionId: ctx.sessionManager.getSessionId() });
    ctx.ui.notify(
      value ? 'Automatic baton disabled for the remainder of this session.' : 'Automatic baton enabled for the remainder of this session.',
      'info',
    );
    if (summarizing && value) ctx.abort();
  }
  function disable(context = ctx) { setDisabled(context, true); }
  function watching() { return [percent, tokens, hardPercent, hardTokens].some(value => value !== undefined); }
  function enable(context = ctx) {
    if (!watching()) return;
    setDisabled(context, false);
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
  function ready() {
    return ctx && ctx.isIdle() && !ctx.hasPendingMessages() &&
      !ctx.ui.getEditorText?.().trim();
  }
  function usage() {
    return ctx?.getContextUsage?.();
  }
  function exceeds(limit, value) {
    return limit !== undefined && value != null && value > limit;
  }
  function softExceeded() {
    const current = usage();
    return current && ((percent !== undefined && exceeds(percent, current.percent)) ||
      (tokens !== undefined && exceeds(tokens, current.tokens)));
  }
  function hardExceeded() {
    const current = usage();
    return current && (exceeds(hardPercent, current.percent) || exceeds(hardTokens, current.tokens));
  }
  function schedule() {
    clear();
    if (!armed || phase !== 'idle' || !watching()) return;
    timer = setTimer(check, idleSeconds * 1000);
    timer?.unref?.();
  }
  function hardStop() {
    clear(); generation++; armed = false; phase = 'idle'; summary = undefined; summaryFailed = false;
    ignoreNextAbortedSettle = true;
    if (!disabled) {
      disabled = true;
      ctx?.ui.notify('Automatic baton hard stop reached; automatic baton disabled for this session.', 'warning');
    }
    ctx?.abort?.();
  }
  function announceWarning() {
    if (warnAnnounced) return;
    warnAnnounced = true;
    const current = usage();
    const exceeded = [
      percent !== undefined && exceeds(percent, current?.percent) ? `${percent}%` : undefined,
      tokens !== undefined && exceeds(tokens, current?.tokens) ? `${tokens.toLocaleString('en-US')} tokens` : undefined,
    ].filter(Boolean);
    pi.sendMessage({
      customType: 'baton-warning',
      display: true,
      content: `⚠️ Context warning: exceeded the ${exceeded.join(' and ')} warn threshold.`,
    }, { triggerTurn: false });
  }
  function beginWarning() {
    clear();
    if (!armed || phase !== 'idle') return;
    phase = 'warning';
    announceWarning();
    ctx.ui.notify('Passing baton in 10 seconds.  Press Esc to cancel, /baton:disable to disable.', 'warning');
    const current = generation;
    timer = setTimer(() => {
      timer = undefined;
      if (current !== generation || !armed) return;
      if (!ready()) { phase = 'idle'; schedule(); return; }
      if (hardExceeded()) { hardStop(); return; }
      if (!softExceeded()) { phase = 'idle'; schedule(); return; }
      phase = 'summary'; summary = undefined; summaryFailed = false;
      pi.sendUserMessage('Prepare an automatic baton handoff. Produce exactly one self-contained textual reply summarizing what was done and decided, the current state, where work stopped, outstanding next steps, and relevant files and test results. Do not call tools or perform more work. This reply will remain visible in this session history and will be carried into a fresh session.');
    }, 10000);
    timer?.unref?.();
  }
  function check() {
    timer = undefined;
    if (!armed || !ready()) { schedule(); return; }
    if (hardExceeded()) { hardStop(); return; }
    if (softExceeded()) { beginWarning(); return; }
    warnAnnounced = false;
    schedule();
  }
  pi.on('session_start', (_event, context) => {
    ignoreNextAbortedSettle = false;
    cancel(); ctx = context;
    const entries = context.sessionManager.getEntries();
    const marker = entries.slice().reverse().find(entry =>
      entry.type === 'custom' &&
      (entry.customType === 'baton-idle-disabled' || entry.customType === 'baton-idle-enabled') &&
      entry.data?.sessionId === context.sessionManager.getSessionId());
    disabled = marker?.customType === 'baton-idle-disabled';
    try {
      idleSeconds = config.idle;
      percent = config.warn.enabled ? config.warn.percent : undefined;
      tokens = config.warn.enabled ? config.warn.tokens : undefined;
      hardPercent = config.interrupt.enabled ? config.interrupt.percent : undefined;
      hardTokens = config.interrupt.enabled ? config.interrupt.tokens : undefined;
      warnAnnounced = false;
    } catch (error) { percent = tokens = hardPercent = hardTokens = undefined; ctx.ui.notify(`Invalid baton config: ${error.message}`, 'error'); }
    if (!disabled && (percent !== undefined || tokens !== undefined)) {
      const triggers = [
        percent === undefined ? undefined : `> ${percent}%`,
        tokens === undefined ? undefined : `> ${tokens} tokens`,
      ].filter(Boolean).join(' or ');
      ctx.ui.notify(`⚠️ The baton will automatically pass context at ${triggers} after about ${idleSeconds} seconds of idleness.`, 'info');
    }
    if (!disabled && (hardPercent !== undefined || hardTokens !== undefined)) {
      const limits = [hardPercent === undefined ? undefined : `> ${hardPercent}%`, hardTokens === undefined ? undefined : `> ${hardTokens} tokens`].filter(Boolean).join(' or ');
      ctx.ui.notify(`⚠️ The baton will automatically hard stop at ${limits}.`, 'info');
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
  pi.on('session_shutdown', () => { ignoreNextAbortedSettle = false; cancel(); unsubscribe?.(); unsubscribe = undefined; ctx = undefined; });
  pi.on('input', (event, context) => {
    if (event.source === 'extension') return;
    cancel(); ctx = context; armed = !disabled && watching();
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
  let ignoreNextAbortedSettle = false;
  pi.on('agent_settled', (event, context) => {
    ctx = context;
    if (event.aborted) {
      if (ignoreNextAbortedSettle) { ignoreNextAbortedSettle = false; return; }
      cancelWithNotice(); return;
    }
    if (armed && hardExceeded()) { hardStop(); return; }
    if (phase === 'summary') {
      const pass = summary && !summaryFailed && ready();
      cancel();
      if (pass) pi.sendUserMessage('/baton -m submit Continue from this handoff. Resume any outstanding work; if nothing remains or human input is required, briefly report the status and wait.', { expandPromptTemplates: true });
      return;
    }
    if (armed) {
      if (hardExceeded()) { ignoreNextAbortedSettle = true; hardStop(); return; }
      if (softExceeded()) { beginWarning(); return; }
      warnAnnounced = false;
    }
    schedule();
  });
  return { disable, enable };
}
