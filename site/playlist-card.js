/* ============================================================================
   Playlist / account cards — ported from AnyTV Plus (ui144.js: playlists())
   Usage:
     window.PlaylistCards.render(el, lists, { onReload, onDelete, onSelect })
   list = {
     id, name, type: 'xtream' | 'm3u_url', status: 'active'|'free_trial'|'expired'|'deactivated',
     isSelected: bool,
     counts: { live, movies, series }      // optional, shown only on the selected card
   }
   ========================================================================== */
(function (root) {
  'use strict';

  var DOT = { active: 'ok', free_trial: 'warn', trial: 'warn', expired: 'bad', deactivated: 'bad' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function num(n) {
    return n == null ? '—' : Number(n).toLocaleString('en-US');
  }

  function statusLabel(s) {
    return String(s || 'unknown').replace(/_/g, ' ');
  }

  function countsHTML(c) {
    c = c || {};
    var cells = [
      ['LIVE TV', c.live],
      ['MOVIES', c.movies],
      ['SERIES', c.series]
    ];
    return '<div class="pc-counts">' + cells.map(function (p) {
      return '<div><strong>' + num(p[1]) + '</strong><span>' + p[0] + '</span></div>';
    }).join('') + '</div>';
  }

  function cardHTML(p) {
    var sel = !!p.isSelected;
    var kind = p.type === 'xtream' ? 'Xtream account' : 'M3U playlist';
    var dot = DOT[p.status] || '';
    return '<article class="pc-card' + (sel ? ' is-selected' : '') + '" data-id="' + esc(p.id) + '">' +
      '<span class="pc-eyebrow">' + (sel ? 'Selected' : 'Playlist') + '</span>' +
      '<h2 class="pc-title">' + esc(p.name || 'Untitled') + '</h2>' +
      '<p class="pc-sub">' + kind + ' · ' +
        '<span class="pc-status"><i class="pc-dot ' + dot + '"></i>' + esc(statusLabel(p.status)) + '</span>' +
      '</p>' +
      (sel ? countsHTML(p.counts) : '') +
      '<div class="pc-actions">' +
        (sel
          ? '<button class="pc-btn pc-primary" data-act="reload" type="button">↻ Reload content</button>'
          : '<button class="pc-btn pc-primary" data-act="select" type="button">✓ Use playlist</button>') +
        '<button class="pc-btn pc-danger" data-act="delete" type="button">Delete</button>' +
      '</div>' +
    '</article>';
  }

  function emptyHTML() {
    return '<div class="pc-empty">' +
      '<h3>Your library starts here</h3>' +
      '<p>Add an Xtream account or an M3U playlist to fill this page.</p>' +
      '<button class="pc-btn pc-primary" data-act="add" type="button">＋ Add your first playlist</button>' +
    '</div>';
  }

  function render(mount, lists, opts) {
    if (!mount) return;
    opts = opts || {};
    lists = Array.isArray(lists) ? lists : [];
    mount.innerHTML = lists.length ? lists.map(cardHTML).join('') : emptyHTML();

    mount.onclick = function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn || btn.disabled) return;
      var act = btn.getAttribute('data-act');
      var card = btn.closest('.pc-card');
      var id = card ? card.getAttribute('data-id') : null;
      var item = lists.filter(function (p) { return String(p.id) === String(id); })[0];

      if (act === 'reload' && opts.onReload) return opts.onReload(item, btn);
      if (act === 'select' && opts.onSelect) return opts.onSelect(item, btn);
      if (act === 'delete' && opts.onDelete) return opts.onDelete(item, btn);
      if (act === 'add' && opts.onAdd) return opts.onAdd(btn);
    };
  }

  root.PlaylistCards = { render: render, cardHTML: cardHTML, num: num };

  /* ---- auto-wire the #pcGrid mount when the page provides one ------------ */
  function seedCounts() {
    var c = root.MyTVCounts;
    return c ? { live: c.live, movies: c.movies, series: c.series } : null;
  }

  function boot() {
    var grid = document.getElementById('pcGrid');
    if (!grid || !root.PlaylistCards) return;

    // Demo state until real accounts are wired in. Replace this array with your
    // own data (or call PlaylistCards.render directly).
    var lists = root.MyTVPlaylists || [{
      id: 'pool',
      name: 'Pool',
      type: 'xtream',
      status: 'active',
      isSelected: true,
      counts: seedCounts() || { live: 5482, movies: 19007, series: 3757 }
    }];

    function paint() {
      render(grid, lists, {
        onReload: function (item, btn) {
          btn.disabled = true;
          var old = btn.innerHTML;
          btn.innerHTML = '↻ Reloading…';
          // hook your refresh here (e.g. fetch the catalogue again)
          setTimeout(function () {
            btn.disabled = false;
            btn.innerHTML = old;
          }, 700);
        },
        onSelect: function (item) {
          lists.forEach(function (p) { p.isSelected = p === item; });
          paint();
        },
        onDelete: function (item) {
          lists = lists.filter(function (p) { return p !== item; });
          paint();
        },
        onAdd: function () {
          // open your add-playlist dialog here
        }
      });
      var badge = document.getElementById('pcCount');
      if (badge) badge.textContent = lists.length + (lists.length === 1 ? ' account' : ' accounts');
    }

    paint();
    // counts arrive after the catalogue loads
    root.addEventListener('mytv:counts', function () {
      lists.forEach(function (p) {
        if (p.isSelected && !p.counts) p.counts = seedCounts();
      });
      paint();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);