(() => {
  const nav = document.getElementById('admin-nav');
  const body = document.getElementById('admin-body');
  if (!nav || !body || window.tripDemo) return;

  let activeSection = null;
  let renderSequence = 0;
  const extraSections = [
    { id: 'backups', label: 'Backups', icon: 'database' },
    { id: 'activity', label: 'Activity log', icon: 'list' },
  ];
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const dateLabel = value => value ? new Date(value).toLocaleString() : tl('Not available');
  const byteLabel = value => {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  };
  const showError = (message, retryId) => {
    body.innerHTML = '<section class="set-card"><div class="card-top"><h3>' + escapeHtml(tl('Could not load this section')) +
      '</h3></div><p class="form-error">' + escapeHtml(message) + '</p><button type="button" class="pill-button" id="' +
      escapeHtml(retryId) + '">' + escapeHtml(tl('Try again')) + '</button></section>';
  };
  const dotStatus = { backups: false, activity: false };
  const setDot = (section, on) => {
    dotStatus[section] = on;
    const dot = nav.querySelector('[data-extra-section="' + section + '"] i');
    if (dot) { dot.className = on ? 'dot-on' : 'dot-off'; dot.setAttribute('aria-label', tl(on ? 'On' : 'Off')); }
  };
  const updateTabs = () => {
    nav.querySelectorAll('button[role="tab"]').forEach(button => {
      const selected = button.dataset.extraSection === activeSection ||
        (!activeSection && button.getAttribute('aria-selected') === 'true' && !button.dataset.extraSection);
      button.setAttribute('aria-selected', String(selected));
    });
  };
  const ensureTabs = () => {
    if (!nav.querySelector('button[data-section]')) return;
    for (const section of extraSections) {
      if (nav.querySelector('[data-extra-section="' + section.id + '"]')) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', 'false');
      button.dataset.extraSection = section.id;
      button.innerHTML = escapeHtml(tl(section.label)) + '<i class="' + (dotStatus[section.id] ? 'dot-on' : 'dot-off') + '" aria-hidden="true"></i>';
      button.addEventListener('click', () => {
        activeSection = section.id;
        updateTabs();
        render();
      });
      nav.append(button);
    }
    if (activeSection) updateTabs();
  };

  nav.addEventListener('click', event => {
    const existing = event.target.closest('button[data-section]');
    if (existing) activeSection = null;
  }, true);

  const observer = new MutationObserver(() => {
    ensureTabs();
    if (activeSection) render();
  });
  observer.observe(nav, { childList: true });
  ensureTabs();

  async function renderBackups(notice = '') {
    const sequence = ++renderSequence;
    body.innerHTML = '<section class="set-card"><p class="hint">' + escapeHtml(tl('Loading backups…')) + '</p></section>';
    try {
      const status = await api('/api/admin/backups');
      if (sequence !== renderSequence || activeSection !== 'backups') return;
      const latest = status.latestBackup;
      const remote = status.remoteCopy || { state: 'unknown' };
      setDot('backups', !!latest);
      const remoteLabel = remote.state === 'success' ? tl('Successful') :
        remote.state === 'failed' ? tl('Failed') : tl('No report yet');
      const remoteClass = remote.state === 'success' ? 'on' : 'off';
      const backups = Array.isArray(status.backups) ? status.backups : [];
      body.innerHTML =
        '<section class="set-card">' +
          '<div class="card-top"><h3>' + escapeHtml(tl('Backups')) + '</h3><span class="status-pill ' + remoteClass + '">' +
            escapeHtml(tl('Remote copy: {status}', { status: remoteLabel })) + '</span></div>' +
          '<p class="hint">' + escapeHtml(tl('Create and inspect local database backups. The scheduler and retention policy are configured through environment variables.')) + '</p>' +
          (notice ? '<p class="hint activity-notice" role="status">' + escapeHtml(notice) + '</p>' : '') +
          '<div class="admin-extra-grid">' +
            '<div class="admin-extra-stat"><span class="label">' + escapeHtml(tl('Latest backup')) + '</span><strong>' +
              escapeHtml(latest?.name || tl('No backup yet')) + '</strong><span class="hint">' +
              escapeHtml(latest ? dateLabel(latest.createdAt) + ' · ' + byteLabel(latest.sizeBytes) : tl('The first backup has not run yet.')) + '</span></div>' +
            '<div class="admin-extra-stat"><span class="label">' + escapeHtml(tl('Next scheduled backup')) + '</span><strong>' +
              escapeHtml(status.nextRunAt ? dateLabel(status.nextRunAt) : tl('Not scheduled yet')) + '</strong><span class="hint">' +
              escapeHtml(tl('Every {hours} hours', { hours: status.intervalHours })) + '</span></div>' +
            '<div class="admin-extra-stat"><span class="label">' + escapeHtml(tl('Retention')) + '</span><strong>' +
              escapeHtml(tl('{days} days', { days: status.retentionDays })) + '</strong><span class="hint">' +
              escapeHtml(tl('Older backups are pruned by the scheduler.')) + '</span></div>' +
            '<div class="admin-extra-stat"><span class="label">' + escapeHtml(tl('Off-host copy')) + '</span><strong>' +
              escapeHtml(remoteLabel) + '</strong><span class="hint">' +
              escapeHtml(remote.lastAttemptAt ? tl('Last attempt: {time}', { time: dateLabel(remote.lastAttemptAt) }) : tl('No remote-copy report yet. Enable the optional remote-backup profile to report status.')) +
              (remote.lastSuccessAt ? '<br>' + escapeHtml(tl('Last successful copy: {time}', { time: dateLabel(remote.lastSuccessAt) })) : '') +
            '</span></div>' +
          '</div>' +
          '<div class="person-actions"><button type="button" class="primary-button" id="backup-run">' + escapeHtml(tl('Create backup now')) +
            '</button><button type="button" class="pill-button" id="backup-refresh">' + escapeHtml(tl('Refresh')) + '</button></div>' +
          '<p class="form-error" id="backup-error" role="alert"></p>' +
        '</section>' +
        '<section class="set-card"><div class="card-top"><h3>' + escapeHtml(tl('Recent backups')) + '</h3><span class="hint">' +
          escapeHtml(tl('{count} total', { count: backups.length })) + '</span></div>' +
          (backups.length ? backups.map(item => '<div class="set-row"><div><strong class="mono">' + escapeHtml(item.name) +
            '</strong><div class="hint">' + escapeHtml(dateLabel(item.createdAt)) + '</div></div><span class="mono">' +
            escapeHtml(byteLabel(item.sizeBytes)) + '</span></div>').join('') :
            '<p class="hint">' + escapeHtml(tl('No backups have been created yet.')) + '</p>') +
        '</section>';

      body.querySelector('#backup-refresh')?.addEventListener('click', () => renderBackups());
      body.querySelector('#backup-run')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        const error = body.querySelector('#backup-error');
        button.disabled = true;
        button.textContent = tl('Creating…');
        error.textContent = '';
        try {
          const result = await api('/api/admin/backups/run', { method: 'POST' });
          await renderBackups(tl('Created backup {name}', { name: result.createdBackup }));
          if (typeof toast === 'function') toast(tl('Backup created'));
        } catch (err) {
          error.textContent = err.message;
          button.disabled = false;
          button.textContent = tl('Create backup now');
        }
      });
    } catch (error) {
      if (sequence !== renderSequence || activeSection !== 'backups') return;
      showError(error.message, 'backup-retry');
      body.querySelector('#backup-retry')?.addEventListener('click', () => renderBackups());
    }
  }

  async function renderActivity() {
    const sequence = ++renderSequence;
    body.innerHTML = '<section class="set-card"><p class="hint">' + escapeHtml(tl('Loading activity…')) + '</p></section>';
    try {
      const result = await api('/api/admin/activity?limit=100');
      if (sequence !== renderSequence || activeSection !== 'activity') return;
      const events = Array.isArray(result.events) ? result.events : [];
      setDot('activity', events.length > 0);
      const labels = {
        sign_in: tl('Sign-in'), account_created: tl('Account created'), account_claimed: tl('Account claimed'),
        settings_changed: tl('Settings changed'), ban_added: tl('IP ban added'), ban_removed: tl('IP ban removed'),
        backup_created: tl('Manual backup'), scheduled_backup_created: tl('Scheduled backup'),
      };
      body.innerHTML =
        '<section class="set-card"><div class="card-top"><h3>' + escapeHtml(tl('Activity log')) +
          '</h3><button type="button" class="pill-button" id="activity-refresh">' + escapeHtml(tl('Refresh')) + '</button></div>' +
          '<p class="hint">' + escapeHtml(tl('The latest 100 sign-ins, settings changes, IP bans and backup events. Secret values are not recorded.')) + '</p>' +
          (events.length ? '<div class="activity-list">' + events.map(item =>
            '<article class="activity-event"><div><div class="activity-event-summary">' +
              escapeHtml(item.summary || tl(labels[item.type] || 'Activity')) + '</div><div class="activity-event-meta">' +
              '<span>' + escapeHtml(item.actorName || tl('System')) + '</span>' +
              (item.ip ? '<span class="mono">' + escapeHtml(item.ip) + '</span>' : '') +
              '<span>' + escapeHtml(labels[item.type] || tl('Activity')) + '</span>' +
            '</div></div><time class="activity-event-time" datetime="' + escapeHtml(item.createdAt) + '">' +
              escapeHtml(dateLabel(item.createdAt)) + '</time></article>'
          ).join('') + '</div>' : '<p class="hint">' + escapeHtml(tl('No activity has been recorded yet.')) + '</p>') +
        '</section>';
      body.querySelector('#activity-refresh')?.addEventListener('click', () => renderActivity());
    } catch (error) {
      if (sequence !== renderSequence || activeSection !== 'activity') return;
      showError(error.message, 'activity-retry');
      body.querySelector('#activity-retry')?.addEventListener('click', () => renderActivity());
    }
  }

  function render() {
    if (activeSection === 'backups') void renderBackups();
    else if (activeSection === 'activity') void renderActivity();
  }
})();
