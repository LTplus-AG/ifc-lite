/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Static assets of the standalone IDS HTML report built by
 * `buildReportHTML` in `./idsExportService.ts`.
 *
 * The exported report is one self-contained document that never shares a DOM
 * with the live viewer, so it carries its own stylesheet (including the
 * `:root { --pass: ...; --fail: ...; }` token block) and its own inline
 * script for search, filtering, sorting and click-to-copy GlobalIds. Neither
 * string interpolates report data: every value they need is read from the
 * rendered DOM at runtime.
 */

/** Content of the report's `<style>` element, verbatim. */
export const IDS_REPORT_STYLES = `
    :root {
      --pass: #22c55e; --pass-bg: #dcfce7; --pass-border: #86efac;
      --fail: #ef4444; --fail-bg: #fef2f2; --fail-border: #fca5a5;
      --warn: #eab308; --muted: #6b7280; --border: #e5e7eb;
      --bg: #f8fafc; --card: #fff; --hover: #f1f5f9;
    }
    * { box-sizing: border-box; margin: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 1400px; margin: 0 auto; padding: 20px; background: var(--bg); color: #1e293b; line-height: 1.5; }
    h1 { font-size: 1.5rem; margin-bottom: 4px; }
    h2 { font-size: 1.25rem; margin-bottom: 8px; }
    h3 { font-size: 1rem; }
    .card { background: var(--card); border-radius: 8px; padding: 20px; margin-bottom: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04); }
    .meta { color: var(--muted); font-size: 0.875rem; margin-top: 4px; }
    .meta span { margin-right: 16px; }

    /* Summary grid */
    .summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin-top: 12px; }
    .stat { text-align: center; padding: 12px; background: var(--bg); border-radius: 8px; border: 1px solid var(--border); }
    .stat .value { font-size: 1.75rem; font-weight: 700; }
    .stat .label { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; }
    .stat.pass .value { color: var(--pass); }
    .stat.fail .value { color: var(--fail); }

    /* Progress bar */
    .progress { height: 8px; background: var(--fail-bg); border-radius: 4px; overflow: hidden; margin: 8px 0; }
    .progress-fill { height: 100%; background: var(--pass); border-radius: 4px; transition: width 0.3s; }

    /* Filter toolbar */
    .toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; flex-wrap: wrap; }
    .toolbar input[type="text"] { padding: 6px 12px; border: 1px solid var(--border); border-radius: 6px; font-size: 0.875rem; min-width: 200px; }
    .toolbar input[type="text"]:focus { outline: none; border-color: #3b82f6; box-shadow: 0 0 0 2px rgba(59,130,246,0.2); }
    .filter-btn { padding: 5px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--card); cursor: pointer; font-size: 0.8rem; font-weight: 500; }
    .filter-btn:hover { background: var(--hover); }
    .filter-btn.active { background: #1e293b; color: white; border-color: #1e293b; }
    .result-count { color: var(--muted); font-size: 0.8rem; margin-left: auto; }

    /* Specification sections */
    .spec { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 12px; overflow: hidden; }
    .spec-header { padding: 16px; cursor: pointer; display: flex; align-items: flex-start; gap: 12px; }
    .spec-header:hover { background: var(--hover); }
    .spec-indicator { font-size: 1.25rem; margin-top: 2px; transition: transform 0.2s; }
    .spec.open .spec-indicator { transform: rotate(90deg); }
    .spec-info { flex: 1; }
    .spec-info h3 { display: flex; align-items: center; gap: 8px; }
    .spec-desc { color: var(--muted); font-size: 0.875rem; margin-top: 4px; }
    .spec-stats { display: flex; gap: 16px; font-size: 0.8rem; color: var(--muted); margin-top: 8px; }
    .spec-body { display: none; border-top: 1px solid var(--border); }
    .spec.open .spec-body { display: block; }

    /* Entity table */
    table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
    th { padding: 8px 12px; text-align: left; background: var(--bg); font-weight: 600; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); cursor: pointer; user-select: none; white-space: nowrap; border-bottom: 2px solid var(--border); }
    th:hover { background: #e2e8f0; }
    th .sort-icon { margin-left: 4px; opacity: 0.3; }
    th.sorted .sort-icon { opacity: 1; }
    td { padding: 8px 12px; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
    tr.entity-row:hover { background: var(--hover); }
    tr.entity-row[data-status="fail"] { background: #fefce8; }
    tr.entity-row[data-status="fail"]:hover { background: #fef9c3; }

    /* Badges */
    .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 0.7rem; font-weight: 700; letter-spacing: 0.05em; }
    .badge-pass { background: var(--pass-bg); color: #166534; border: 1px solid var(--pass-border); }
    .badge-fail { background: var(--fail-bg); color: #991b1b; border: 1px solid var(--fail-border); }
    .badge-spec { font-size: 0.7rem; padding: 2px 6px; }

    /* Columns */
    .col-status { width: 60px; }
    .col-type { width: 140px; font-family: monospace; font-size: 0.8rem; }
    .col-name { min-width: 120px; }
    .col-globalid { width: 200px; }
    .col-expressid { width: 70px; text-align: right; font-family: monospace; }
    .col-reqs { width: 60px; text-align: center; }
    .col-details { min-width: 200px; }

    /* GlobalId */
    code.globalid { font-size: 0.75rem; background: #f1f5f9; padding: 2px 6px; border-radius: 3px; cursor: pointer; word-break: break-all; }
    code.globalid:hover { background: #e2e8f0; }
    code.globalid.copied { background: var(--pass-bg); }

    /* Requirement details */
    details summary { cursor: pointer; color: var(--fail); font-size: 0.8rem; }
    details summary:hover { text-decoration: underline; }
    .req-list { padding: 8px 0; }
    .req-detail { padding: 6px 0; border-bottom: 1px solid #f1f5f9; }
    .req-detail:last-child { border-bottom: none; }
    .req-facet { display: inline-block; background: #f1f5f9; padding: 1px 6px; border-radius: 3px; font-size: 0.7rem; font-weight: 600; text-transform: uppercase; color: var(--muted); margin-right: 6px; }
    .req-desc { font-size: 0.8rem; }
    .req-failure { color: var(--fail); font-size: 0.8rem; margin-top: 2px; }
    .req-values { display: flex; gap: 16px; font-size: 0.75rem; color: var(--muted); margin-top: 2px; }
    .req-values code { background: #fef3c7; padding: 1px 4px; border-radius: 2px; color: #92400e; }
    .all-pass { color: var(--pass); font-size: 0.8rem; }
    .pass-count { color: var(--pass); font-weight: 600; }
    .total-count { color: var(--muted); }

    /* Two-rates (check level vs specification level) */
    .two-rates { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-top: 16px; }
    .rate-block { padding: 12px; background: var(--bg); border-radius: 8px; border: 1px solid var(--border); }
    .rate-block-header { display: flex; align-items: baseline; gap: 8px; margin-bottom: 6px; }
    .rate-value { font-size: 1.5rem; font-weight: 700; }
    .rate-label { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; }
    .rate-detail { color: var(--muted); font-size: 0.8rem; margin-top: 4px; }
    .rate-explainer { font-size: 0.8rem; color: var(--muted); margin-top: 12px; line-height: 1.6; }
    .export-note { font-size: 0.8rem; color: var(--muted); margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border); }

    /* Requirement groups */
    .req-groups { padding: 16px; }
    .req-groups h4 { margin-bottom: 10px; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .req-group { border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; margin-bottom: 8px; }
    .req-group-pass { background: var(--pass-bg); border-color: var(--pass-border); }
    .req-group-fail { background: #fffbeb; border-color: var(--warn); }
    .req-group-header { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .req-group-stats { font-size: 0.8rem; color: var(--muted); margin-top: 4px; }
    .req-na { color: var(--muted); }
    .req-group-failures { margin-top: 10px; }
    .req-fail-table { width: 100%; border-collapse: collapse; font-size: 0.8rem; background: var(--card); }
    .req-fail-table th { padding: 6px 10px; text-align: left; background: var(--bg); font-weight: 600; font-size: 0.7rem; text-transform: uppercase; color: var(--muted); border-bottom: 2px solid var(--border); }
    .req-fail-table td { padding: 6px 10px; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
    .col-failure { min-width: 200px; color: var(--fail); }
    .truncation-note { font-size: 0.75rem; color: var(--muted); font-style: italic; margin-top: 6px; padding: 0 10px; }
    /* A truncated field keeps its full text in a title attribute; cue that it is hoverable. */
    .truncated { border-bottom: 1px dotted var(--muted); cursor: help; }
    .truncation-total { font-weight: 600; }

    /* Secondary per-entity table */
    .entity-table-details { padding: 0 16px 16px; }
    .entity-table-details summary { cursor: pointer; font-size: 0.85rem; color: var(--muted); padding: 8px 0; }
    .entity-table-details summary:hover { color: #1e293b; }
    .entity-table-details table { border-top: 1px solid var(--border); }

    /* Responsive */
    @media (max-width: 768px) {
      .col-globalid, .col-expressid { display: none; }
      .toolbar { flex-direction: column; }
      .toolbar input[type="text"] { width: 100%; min-width: unset; }
    }

    /* Print */
    @media print {
      body { background: white; max-width: none; }
      .card { box-shadow: none; border: 1px solid #ddd; }
      .toolbar { display: none; }
      .spec.open .spec-body { display: block; }
      details { open; }
      details[open] summary { display: none; }
    }

    .hidden { display: none !important; }
  `;

/** Content of the report's `<script>` element, verbatim. */
export const IDS_REPORT_SCRIPT = `
    let currentFilter = 'all';
    // Snapshot of the per-entity <details> open/closed state taken the moment
    // a search/filter starts, so clearing it restores what the reader had
    // rather than leaving every group forced open. Null while unfiltered.
    let detailsRestore = null;
    // Same snapshot for the outer .spec accordions, which ship collapsed
    // unless the specification failed. Taken and released together with
    // detailsRestore, so the two can never disagree about what "unfiltered"
    // looked like.
    let specRestore = null;

    function toggleSpec(i) {
      document.getElementById('spec-' + i).classList.toggle('open');
    }

    function setFilter(filter) {
      currentFilter = filter;
      document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === filter);
      });
      filterAll();
    }

    function filterAll() {
      const search = document.getElementById('search').value.toLowerCase();
      let visible = 0, total = 0;

      document.querySelectorAll('.entity-row').forEach(row => {
        total++;
        const status = row.dataset.status;
        // Visible cell text is truncated to a character budget, so also match
        // against the full values kept in data-* attributes and in the title
        // attributes that carry the untruncated text. Only the spans emitted by
        // truncateField do — a bare [title] sweep would also pick up the
        // GlobalId cell's static "Click to copy" hint, and every row would then
        // match a search for "to".
        const titles = Array.from(row.querySelectorAll('.truncated[title]'))
          .map(el => el.getAttribute('title'))
          .join(' ');
        const text = (row.textContent + ' ' + (row.dataset.name || '') + ' ' + (row.dataset.type || '') + ' ' + titles).toLowerCase();
        const matchesFilter = currentFilter === 'all' || status === currentFilter;
        const matchesSearch = !search || text.includes(search);
        const show = matchesFilter && matchesSearch;
        row.classList.toggle('hidden', !show);
        if (show) visible++;
      });

      // The per-entity table lives inside a collapsed <details>, so un-hiding
      // a row there is not enough to SHOW it: the counter would read
      // "1 of 3 rows shown" while the reader sees an empty page and no cue
      // that the match is behind a disclosure. Open any group that holds a
      // surviving row while a search/filter is active, and put the reader's
      // own open/closed state back when the search is cleared.
      //
      // The <details> is itself inside a .spec accordion whose .spec-body is
      // display:none unless the spec carries the "open" class — and only a
      // FAILING spec ships with it. So for an all-passing specification,
      // opening the disclosure alone still leaves the match invisible; the
      // spec has to be opened too, on the same rule and with the same restore.
      const groups = document.querySelectorAll('details.entity-table-details');
      const specs = document.querySelectorAll('.spec');
      if (search || currentFilter !== 'all') {
        if (detailsRestore === null) {
          detailsRestore = Array.prototype.map.call(groups, function (d) { return d.open; });
          specRestore = Array.prototype.map.call(specs, function (s) { return s.classList.contains('open'); });
        }
        groups.forEach(d => {
          if (d.querySelector('.entity-row:not(.hidden)')) d.open = true;
        });
        specs.forEach(s => {
          if (s.querySelector('.entity-row:not(.hidden)')) s.classList.add('open');
        });
      } else if (detailsRestore !== null) {
        groups.forEach((d, i) => { d.open = detailsRestore[i]; });
        specs.forEach((s, i) => { s.classList.toggle('open', specRestore[i]); });
        detailsRestore = null;
        specRestore = null;
      }

      document.getElementById('result-count').textContent =
        search || currentFilter !== 'all'
          ? visible + ' of ' + total + ' rows shown'
          : total + ' rows';
    }

    function sortTable(specIndex, colIndex) {
      const tbody = document.getElementById('tbody-' + specIndex);
      const rows = Array.from(tbody.querySelectorAll('tr.entity-row'));

      const th = tbody.parentElement.querySelectorAll('th')[colIndex];
      const asc = !th.classList.contains('sorted-asc');

      tbody.parentElement.querySelectorAll('th').forEach(h => {
        h.classList.remove('sorted', 'sorted-asc', 'sorted-desc');
      });
      th.classList.add('sorted', asc ? 'sorted-asc' : 'sorted-desc');

      rows.sort((a, b) => {
        let aVal = a.cells[colIndex].textContent.trim();
        let bVal = b.cells[colIndex].textContent.trim();

        if (colIndex === 4) {
          return asc ? Number(aVal) - Number(bVal) : Number(bVal) - Number(aVal);
        }

        return asc ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      });

      rows.forEach(row => tbody.appendChild(row));
    }

    document.addEventListener('click', function(e) {
      if (e.target.classList.contains('globalid') && e.target.textContent !== '\\u2014') {
        navigator.clipboard.writeText(e.target.textContent).then(() => {
          e.target.classList.add('copied');
          setTimeout(() => e.target.classList.remove('copied'), 1000);
        });
      }
    });
    filterAll();
  `;
