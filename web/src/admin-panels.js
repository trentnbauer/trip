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
  // Read from the settings, so the dots are right before a section is opened. The activity log has no off switch.
  const sectionOn = id => id !== 'backups' || !adminState.data?.settings.some(v => v.key === 'BACKUP_DISABLE' && v.value?.toLowerCase() === 'true');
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
      button.innerHTML = escapeHtml(tl(section.label)) + '<i class="' + (sectionOn(section.id) ? 'dot-on' : 'dot-off') + '" aria-label="' + escapeHtml(sectionOn(section.id) ? tl('On') : tl('Off')) + '"></i>';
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
      const [status, saved] = await Promise.all([api('/api/admin/backups'), api('/api/admin/settings')]);
      const s = Object.fromEntries(saved.settings.map(v => [v.key, v]));
      if (sequence !== renderSequence || activeSection !== 'backups') return;
      const latest = status.latestBackup;
      const backups = Array.isArray(status.backups) ? status.backups : [];
      body.innerHTML =
        '<section class="set-card">' +
          '<div class="card-top"><h3>' + escapeHtml(tl('Backups')) + '</h3></div>' +
          '<p class="hint">' + escapeHtml(tl('Create and inspect local database backups.')) + '</p>' +
          (notice ? '<p class="hint activity-notice" role="status">' + escapeHtml(notice) + '</p>' : '') +
          '<div class="admin-extra-grid">' +
            '<div class="admin-extra-stat"><span class="label">' + escapeHtml(tl('Latest backup')) + '</span><strong>' +
              escapeHtml(latest?.name || tl('No backup yet')) + '</strong><span class="hint">' +
              escapeHtml(latest ? dateLabel(latest.createdAt) + ' · ' + byteLabel(latest.sizeBytes) : tl('The first backup has not run yet.')) + '</span></div>' +
            '<div class="admin-extra-stat"><span class="label">' + escapeHtml(tl('Next scheduled backup')) + '</span><strong>' +
              escapeHtml(!status.enabled ? tl('Off') : status.nextRunAt ? dateLabel(status.nextRunAt) : tl('Not scheduled yet')) + '</strong><span class="hint">' +
              escapeHtml(status.enabled ? tl('Every {hours} hours', { hours: status.intervalHours }) : tl('Only when you make one here.')) + '</span></div>' +
            '<div class="admin-extra-stat"><span class="label">' + escapeHtml(tl('Retention')) + '</span><strong>' +
              escapeHtml(tl('{days} days', { days: status.retentionDays })) + '</strong><span class="hint">' +
              escapeHtml(tl('Older backups are removed automatically.')) + '</span></div>' +
          '</div>' +
          '<div class="person-actions"><button type="button" class="primary-button" id="backup-run">' + escapeHtml(tl('Create backup now')) +
            '</button><button type="button" class="pill-button" id="backup-refresh">' + escapeHtml(tl('Refresh')) + '</button></div>' +
          '<p class="form-error" id="backup-error" role="alert"></p>' +
        '</section>' +
        '<section class="set-card"><div class="card-top"><h3>' + escapeHtml(tl('Scheduled backups')) + '</h3><button type="button" class="switch" role="switch" id="backup-switch" aria-checked="' + status.enabled +
          '" aria-label="' + escapeHtml(tl('Scheduled backups')) + '"' + (s.BACKUP_DISABLE?.locked ? ' disabled' : '') + '></button></div><p class="hint">' + escapeHtml(tl('The switch works at once. Changes to the schedule below apply when Trip restarts.')) + '</p>' +
          [['BACKUP_INTERVAL_HOURS', tl('Hours between backups'), '24'], ['BACKUP_RETENTION_DAYS', tl('Days to keep backups'), '30']].map(([key, label, ph]) =>
            '<label class="admin-field"><span class="label">' + escapeHtml(label) + '</span><input class="set-field mono" inputmode="numeric" data-backup-setting="' + key + '" value="' +
            escapeHtml(s[key]?.value || '') + '" placeholder="' + ph + '"' + (s[key]?.locked ? ' disabled' : '') + '></label>').join('') +
          '<div class="set-row"><div>' + escapeHtml(tl('Back up when Trip starts')) + '</div><button type="button" class="switch" role="switch" id="backup-on-start" aria-checked="' +
            (s.BACKUP_RUN_ON_START?.value !== 'false') + '" aria-label="' + escapeHtml(tl('Back up when Trip starts')) + '"' + (s.BACKUP_RUN_ON_START?.locked ? ' disabled' : '') + '></button></div>' +
          (['BACKUP_DISABLE', 'BACKUP_INTERVAL_HOURS', 'BACKUP_RETENTION_DAYS', 'BACKUP_RUN_ON_START'].some(k => s[k]?.locked) ? '<p class="lock-note">🔒 ' + escapeHtml(tl('Some of these are set in the environment, which wins on restart.')) + '</p>' : '') +
          '<p class="form-error" id="backup-setting-error" role="alert"></p>' +
        '</section>' +
        '<section class="set-card"><div class="card-top"><h3>' + escapeHtml(tl('Recent backups')) + '</h3><span class="hint">' +
          escapeHtml(tl('{count} total', { count: backups.length })) + '</span></div>' +
          (backups.length ? backups.map(item => '<div class="set-row"><div><strong class="mono">' + escapeHtml(item.name) +
            '</strong><div class="hint">' + escapeHtml(dateLabel(item.createdAt)) + '</div></div><span class="mono">' +
            escapeHtml(byteLabel(item.sizeBytes)) + '</span></div>').join('') :
            '<p class="hint">' + escapeHtml(tl('No backups have been created yet.')) + '</p>') +
        '</section>';

      body.querySelector('#backup-refresh')?.addEventListener('click', () => renderBackups());
      const save = async (key, value) => {
        const error = body.querySelector('#backup-setting-error');
        error.textContent = '';
        try {
          adminState.data = await api('/api/admin/settings', json('PATCH', { values: { [key]: value } }));
          if (typeof toast === 'function') toast(tl('Saved'));
          return true;
        } catch (err) { error.textContent = err.message; return false; }
      };
      body.querySelectorAll('[data-backup-setting]').forEach(field => field.addEventListener('change', () => save(field.dataset.backupSetting, field.value.trim() || null)));
      body.querySelector('#backup-switch')?.addEventListener('click', async () => {
        if (status.enabled && !await askConfirm('Turn scheduled backups off?', tl('Trip stops making backups by itself, so changes made from now on are lost if its database is damaged. Backups you already have are kept, and you can still make one here.'), 'Turn off')) return;
        // Drawing the sections again corrects the dot, and this section with it.
        if (await save('BACKUP_DISABLE', status.enabled ? 'true' : null)) renderAdmin();
      });
      body.querySelector('#backup-on-start')?.addEventListener('click', async event => {
        const button = event.currentTarget, on = button.getAttribute('aria-checked') !== 'true';
        if (await save('BACKUP_RUN_ON_START', String(on))) button.setAttribute('aria-checked', String(on));
      });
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
      const labels = {
        sign_in: tl('Sign-in'), account_created: tl('Account created'), account_claimed: tl('Account claimed'), password_reset: tl('Password reset'),
        settings_changed: tl('Settings changed'), garage_updated: tl('Sent to Garage'), ban_added: tl('IP ban added'), ban_removed: tl('IP ban removed'),
        api_key_created: tl('API key made'), api_key_removed: tl('API key removed'), api_key_used: tl('API key used'),
        backup_created: tl('Manual backup'), scheduled_backup_created: tl('Scheduled backup'),
        trip_sharing_changed: tl('Trip sharing changed'), trip_deleted: tl('Trip deleted'), trip_changed_by_admin: tl('Trip changed by an admin'),
      };
      body.innerHTML =
        '<section class="set-card"><div class="card-top"><h3>' + escapeHtml(tl('Activity log')) +
          '</h3><button type="button" class="pill-button" id="activity-refresh">' + escapeHtml(tl('Refresh')) + '</button></div>' +
          '<p class="hint">' + escapeHtml(tl('The latest 100 sign-ins, settings changes, IP bans, backup events, changes to who can see a trip, deleted trips and admin changes to other people’s trips. Secret values are not recorded.')) + '</p>' +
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
