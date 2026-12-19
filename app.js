/* ============================================================
   FINANZAS CASA · APP PRINCIPAL (Supabase + PWA v3)
   ============================================================ */

(() => {
  'use strict';

  const MONTHS_ES = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];
  const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const SPLIT_LABELS = {
    familiar: 'Familiar',
    pareja: 'En pareja',
    personal: 'Personal',
    custom: 'Personalizado'
  };
  const CARD_COLORS = ['#0056b3', '#ff441f', '#e11d48', '#8b5cf6', '#10b981', '#f59e0b', '#06b6d4', '#ec4899'];

  let sb = null;
  let currentUser = null;

  const state = {
    selectedPeriod: getInitialPeriod(), // 'YYYY-MM'
    summaryMode: 'person', // 'person' | 'card'
    activeTab: 'tabSummary',
    people: [],
    cards: [],
    cycles: [],
    allCyclesForAlerts: [],
    installments: [],
    activeMsiExpenses: [],
    pendingTx: [],
    recentGuestNames: [],
    expandedKeys: new Set(),

    expCardId: null,
    expSplitType: 'familiar',
    expPersonalPersonId: null,
    customMode: 'equal',
    customParticipants: [],

    cardColor: CARD_COLORS[0]
  };

  // ============================================================
  // DATE & CURRENCY HELPERS (America/Mexico_City safe)
  // ============================================================
  function getTodayMexicoStr() {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    return fmt.format(new Date());
  }

  function getInitialPeriod() {
    return getTodayMexicoStr().slice(0, 7);
  }

  function shiftPeriod(periodStr, deltaMonths) {
    const [y, m] = periodStr.split('-').map(Number);
    const d = new Date(y, m - 1 + deltaMonths, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function formatPeriodLong(periodStr) {
    const [y, m] = periodStr.split('-').map(Number);
    return `${MONTHS_ES[m - 1]} ${y}`;
  }

  function formatDateShort(dateStr) {
    if (!dateStr) return '';
    const [, m, d] = dateStr.split('-').map(Number);
    return `${d} ${MONTHS_SHORT[m - 1]}`;
  }

  function diffDays(dateStrA, dateStrB) {
    const [y1, m1, d1] = dateStrA.split('-').map(Number);
    const [y2, m2, d2] = dateStrB.split('-').map(Number);
    const utc1 = Date.UTC(y1, m1 - 1, d1);
    const utc2 = Date.UTC(y2, m2 - 1, d2);
    return Math.round((utc1 - utc2) / 86400000);
  }

  function clampDay(year, monthIndex0, day) {
    const maxDay = new Date(year, monthIndex0 + 1, 0).getDate();
    return Math.min(day, maxDay);
  }

  function computeInstallmentSchedule(purchaseDateStr, cutDay, dueDay, totalMonths) {
    const [py, pm, pd] = purchaseDateStr.split('-').map(Number);
    const m0 = pm - 1;
    const effCut = clampDay(py, m0, cutDay);

    let cutYear = py;
    let cutMonth = m0;
    if (pd > effCut) {
      cutMonth += 1;
      if (cutMonth > 11) { cutMonth = 0; cutYear += 1; }
    }

    let payYear = cutYear;
    let payMonth = cutMonth;
    if (dueDay <= cutDay) {
      payMonth += 1;
      if (payMonth > 11) { payMonth = 0; payYear += 1; }
    }

    const schedule = [];
    for (let i = 0; i < totalMonths; i++) {
      const dt = new Date(payYear, payMonth + i, 1);
      const y = dt.getFullYear();
      const m = dt.getMonth();
      const dd = clampDay(y, m, dueDay);
      const billing_period = `${y}-${String(m + 1).padStart(2, '0')}`;
      const due_date = `${billing_period}-${String(dd).padStart(2, '0')}`;
      schedule.push({ month_number: i + 1, billing_period, due_date });
    }
    return schedule;
  }

  function money(n) {
    const num = Number(n || 0);
    return '$' + num.toLocaleString('es-MX', {
      minimumFractionDigits: num % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2
    });
  }

  function moneyExact(n) {
    return '$' + Number(n || 0).toLocaleString('es-MX', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function normalizeGuestName(raw) {
    const cleaned = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!cleaned) return '';
    return cleaned.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function splitCentsEqually(totalCents, count, remainderIdx = 0) {
    const base = Math.floor(totalCents / count);
    const rem = totalCents - base * count;
    const arr = new Array(count).fill(base);
    if (rem > 0) arr[remainderIdx] += rem;
    return arr;
  }

  // ============================================================
  // BOOTSTRAP & AUTH
  // ============================================================
  function getSupabaseCreds() {
    const cfg = window.APP_CONFIG || {};
    const url = (cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes('PEGA_AQUI'))
      ? cfg.SUPABASE_URL.trim()
      : (localStorage.getItem('finanzas_sb_url') || '').trim();
    const key = (cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes('PEGA_AQUI'))
      ? cfg.SUPABASE_ANON_KEY.trim()
      : (localStorage.getItem('finanzas_sb_key') || '').trim();
    return { url, key };
  }

  function initSupabaseClient(url, key) {
    sb = window.supabase.createClient(url, key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false
      }
    });
  }

  function showScreen(id) {
    ['setupScreen', 'loginScreen', 'appShell'].forEach(s => {
      document.getElementById(s).classList.toggle('hidden', s !== id);
    });
  }

  let appEnteredForUserId = null;

  function triggerEnterApp(user) {
    if (!user) return;
    currentUser = user;
    if (appEnteredForUserId === user.id) return;
    appEnteredForUserId = user.id;
    // Dispatch outside onAuthStateChange so GoTrue releases navigator.locks first
    setTimeout(() => { enterApp(); }, 0);
  }

  async function boot() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    bindGlobalEvents();

    const { url, key } = getSupabaseCreds();
    if (!url || !key) {
      showScreen('setupScreen');
      return;
    }

    initSupabaseClient(url, key);

    sb.auth.onAuthStateChange((event, session) => {
      if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session?.user) {
        triggerEnterApp(session.user);
      } else if (event === 'SIGNED_OUT') {
        appEnteredForUserId = null;
        currentUser = null;
        showScreen('loginScreen');
      }
    });

    const { data: { session } } = await sb.auth.getSession();
    if (session?.user) {
      triggerEnterApp(session.user);
    } else {
      showScreen('loginScreen');
    }
  }

  async function enterApp() {
    showScreen('appShell');
    document.getElementById('currentUserEmail').textContent = currentUser?.email || '';
    updateMonthHeader();
    await loadAllData();
  }

  // ============================================================
  // DATA LOADING (SUPABASE)
  // ============================================================
  let loadSeq = 0;

  async function loadAllData() {
    const mySeq = ++loadSeq;
    const refreshBtn = document.getElementById('refreshBtn');
    refreshBtn.textContent = '…';
    try {
      const today = getTodayMexicoStr();
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Tiempo de espera agotado al conectar con Supabase')), 12000)
      );

      const queriesPromise = Promise.all([
        sb.from('people').select('*').eq('is_active', true).order('sort_order', { ascending: true }),
        sb.from('cards').select('*').order('created_at', { ascending: true }),
        sb.from('installments')
          .select(`
            id, expense_id, card_id, month_number, amount, billing_period, due_date,
            expenses ( id, description, total_amount, purchase_date, split_type, total_months ),
            splits ( id, person_id, guest_name, amount, is_paid )
          `)
          .eq('billing_period', state.selectedPeriod),
        sb.from('card_cycles').select('*').eq('billing_period', state.selectedPeriod),
        sb.from('card_cycles')
          .select('*, cards(id, name, color, owner_id, is_active)')
          .eq('is_paid', false)
          .lte('due_date', shiftDateDays(today, 3)),
        sb.from('pending_transactions')
          .select('*')
          .eq('status', 'pending')
          .order('created_at', { ascending: false }),
        sb.from('expenses')
          .select(`
            id, card_id, description, total_amount, purchase_date, split_type, total_months,
            installments ( id, month_number, amount, billing_period, due_date )
          `)
          .gt('total_months', 1)
          .order('purchase_date', { ascending: false }),
        sb.from('splits')
          .select('guest_name')
          .not('guest_name', 'is', null)
          .limit(100)
      ]);

      const results = await Promise.race([queriesPromise, timeoutPromise]);
      if (mySeq !== loadSeq) return;

      const [
        peopleRes,
        cardsRes,
        instRes,
        cyclesRes,
        alertCyclesRes,
        pendingRes,
        msiRes,
        guestsRes
      ] = results;

      const firstErr = results.find(r => r && r.error)?.error;
      if (firstErr) throw firstErr;

      state.people = peopleRes.data || [];
      state.cards = cardsRes.data || [];
      state.installments = instRes.data || [];
      state.cycles = cyclesRes.data || [];
      state.allCyclesForAlerts = (alertCyclesRes.data || []).filter(c => c.cards?.is_active);
      state.pendingTx = pendingRes.data || [];

      const curPeriod = getTodayMexicoStr().slice(0, 7);
      state.activeMsiExpenses = (msiRes.data || []).filter(exp => {
        const insts = exp.installments || [];
        return insts.some(i => i.billing_period >= curPeriod);
      });

      const guestSet = new Set();
      (guestsRes.data || []).forEach(r => {
        if (r.guest_name) guestSet.add(r.guest_name);
      });
      state.recentGuestNames = Array.from(guestSet).sort();

      renderAll();
    } catch (err) {
      if (mySeq !== loadSeq) return;
      console.error(err);
      showToast('Error al cargar: ' + (err.message || 'revisa tu conexión'));
    } finally {
      if (mySeq === loadSeq) {
        refreshBtn.textContent = '↻';
      }
    }
  }

  function shiftDateDays(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return dt.toISOString().slice(0, 10);
  }

  // ============================================================
  // RENDERING
  // ============================================================
  function updateMonthHeader() {
    document.getElementById('monthLabel').textContent = formatPeriodLong(state.selectedPeriod);
  }

  function renderAll() {
    updateInboxBadge();
    renderAlerts();
    renderSummary();
    renderInbox();
    renderMsiList();
    renderCardsManage();
  }

  function updateInboxBadge() {
    const count = state.pendingTx.length;
    const badge = document.getElementById('inboxBadge');
    badge.textContent = count;
    badge.classList.toggle('hidden', count === 0);
    document.getElementById('inboxCountText').textContent = `${count} pendiente${count === 1 ? '' : 's'}`;
  }

  function getCardMap() {
    const map = {};
    state.cards.forEach(c => { map[c.id] = c; });
    return map;
  }

  function getPersonMap() {
    const map = {};
    state.people.forEach(p => { map[p.id] = p; });
    return map;
  }

  function getCycleForCard(cardId) {
    return state.cycles.find(c => c.card_id === cardId);
  }

  function renderAlerts() {
    const container = document.getElementById('alertsContainer');
    const today = getTodayMexicoStr();
    const alerts = [];

    for (const cyc of state.allCyclesForAlerts) {
      const daysLeft = diffDays(cyc.due_date, today);
      if (daysLeft > 3) continue;

      let label = '';
      let urgent = false;
      if (daysLeft < 0) {
        label = `Venció hace ${Math.abs(daysLeft)} día${Math.abs(daysLeft) === 1 ? '' : 's'}`;
        urgent = true;
      } else if (daysLeft === 0) {
        label = 'Vence HOY';
        urgent = true;
      } else if (daysLeft === 1) {
        label = 'Vence MAÑANA';
        urgent = true;
      } else {
        label = `Vence en ${daysLeft} días`;
      }

      alerts.push({
        cardId: cyc.card_id,
        cardName: cyc.cards.name,
        period: cyc.billing_period,
        dueDate: cyc.due_date,
        label,
        urgent
      });
    }

    alerts.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

    if (alerts.length === 0) {
      container.innerHTML = '';
      return;
    }

    container.innerHTML = alerts.map(a => `
      <div class="alert-pill ${a.urgent ? 'urgent' : 'warn'}">
        <div>
          <strong>${escapeHtml(a.cardName)}</strong> · ${escapeHtml(a.label)} (${formatDateShort(a.dueDate)})
        </div>
        <button class="alert-action" data-jump-period="${a.period}">Ver</button>
      </div>
    `).join('');

    container.querySelectorAll('[data-jump-period]').forEach(btn => {
      btn.addEventListener('click', async () => {
        state.selectedPeriod = btn.dataset.jumpPeriod;
        state.summaryMode = 'card';
        updateMonthHeader();
        updateSummaryModeButtons();
        await loadAllData();
      });
    });
  }

  function computeSummaryData() {
    const cardMap = getCardMap();
    const personMap = getPersonMap();

    let monthTotal = 0;
    let pendingCollect = 0;
    let paidBankTotal = 0;

    const byCard = {};
    const byPerson = {};

    state.people.forEach(p => {
      byPerson[`p:${p.id}`] = {
        key: `p:${p.id}`,
        personId: p.id,
        guestName: null,
        name: p.name,
        isGuest: false,
        total: 0,
        pending: 0,
        cards: {}
      };
    });

    for (const inst of state.installments) {
      const card = cardMap[inst.card_id];
      if (!card) continue;
      const exp = inst.expenses;
      const cycle = getCycleForCard(inst.card_id);
      const cardPaid = Boolean(cycle?.is_paid);

      const instAmt = Number(inst.amount || 0);
      monthTotal += instAmt;

      if (!byCard[card.id]) {
        byCard[card.id] = {
          card,
          dueDate: cycle?.due_date || inst.due_date,
          isPaid: cardPaid,
          total: 0,
          othersTotal: 0,
          othersPaid: 0,
          people: {},
          items: []
        };
      }
      byCard[card.id].total += instAmt;
      byCard[card.id].items.push({ inst, exp });

      for (const sp of (inst.splits || [])) {
        const spAmt = Number(sp.amount || 0);
        const isOwnerShare = sp.person_id && sp.person_id === card.owner_id;
        const pKey = sp.person_id ? `p:${sp.person_id}` : `g:${sp.guest_name}`;
        const pName = sp.person_id ? (personMap[sp.person_id]?.name || 'Persona') : sp.guest_name;

        if (!isOwnerShare) {
          byCard[card.id].othersTotal += spAmt;
          if (sp.is_paid) byCard[card.id].othersPaid += spAmt;
          else pendingCollect += spAmt;
        }

        if (!byCard[card.id].people[pKey]) {
          byCard[card.id].people[pKey] = {
            key: pKey,
            personId: sp.person_id,
            guestName: sp.guest_name,
            name: pName,
            isGuest: !sp.person_id,
            isOwner: isOwnerShare,
            total: 0,
            allPaid: true,
            splitIds: []
          };
        }
        const cp = byCard[card.id].people[pKey];
        cp.total += spAmt;
        cp.splitIds.push(sp.id);
        if (!sp.is_paid) cp.allPaid = false;

        if (!byPerson[pKey]) {
          byPerson[pKey] = {
            key: pKey,
            personId: sp.person_id,
            guestName: sp.guest_name,
            name: pName,
            isGuest: !sp.person_id,
            total: 0,
            pending: 0,
            cards: {}
          };
        }
        const personObj = byPerson[pKey];
        personObj.total += spAmt;
        if (!sp.is_paid && !isOwnerShare) personObj.pending += spAmt;

        if (!personObj.cards[card.id]) {
          personObj.cards[card.id] = {
            card,
            dueDate: cycle?.due_date || inst.due_date,
            cardPaid,
            isOwner: isOwnerShare,
            total: 0,
            allPaid: true,
            splitIds: [],
            byCategory: { familiar: 0, pareja: 0, personal: 0, custom: 0 },
            items: []
          };
        }
        const pc = personObj.cards[card.id];
        pc.total += spAmt;
        pc.splitIds.push(sp.id);
        if (!sp.is_paid) pc.allPaid = false;
        const cat = exp?.split_type || 'custom';
        pc.byCategory[cat] = (pc.byCategory[cat] || 0) + spAmt;
        pc.items.push({
          expenseId: exp?.id,
          description: exp?.description || 'Gasto',
          purchaseDate: exp?.purchase_date,
          splitType: cat,
          monthNumber: inst.month_number,
          totalMonths: exp?.total_months || 1,
          shareAmount: spAmt,
          fullAmount: Number(inst.amount || 0),
          isPaid: sp.is_paid
        });
      }
    }

    Object.values(byCard).forEach(c => {
      if (c.isPaid) paidBankTotal += c.total;
    });

    return { monthTotal, pendingCollect, paidBankTotal, byCard, byPerson };
  }

  function renderSummary() {
    const data = computeSummaryData();
    document.getElementById('kpiTotal').textContent = money(data.monthTotal);
    document.getElementById('kpiPendingCollect').textContent = money(data.pendingCollect);
    document.getElementById('kpiPaidBank').textContent = money(data.paidBankTotal);

    const container = document.getElementById('summaryContent');

    if (state.installments.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-title">Sin gastos en ${formatPeriodLong(state.selectedPeriod)}</span>
          Toca el botón <strong>+</strong> abajo para registrar un gasto o clasifica uno desde <strong>Por clasificar</strong>.
        </div>
      `;
      return;
    }

    if (state.summaryMode === 'person') {
      renderByPerson(container, data.byPerson);
    } else {
      renderByCard(container, data.byCard);
    }
  }

  function renderByPerson(container, byPerson) {
    const today = getTodayMexicoStr();
    const fixedList = Object.values(byPerson).filter(p => !p.isGuest && p.total > 0);
    const guestList = Object.values(byPerson).filter(p => p.isGuest && p.total > 0)
      .sort((a, b) => a.name.localeCompare(b.name));

    const buildPersonCard = (person) => {
      const cardEntries = Object.values(person.cards)
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

      const initials = person.name.slice(0, 2).toUpperCase();

      const subrowsHtml = cardEntries.map(ce => {
        const expandKey = `${person.key}|${ce.card.id}`;
        const isOpen = state.expandedKeys.has(expandKey);
        const daysLeft = diffDays(ce.dueDate, today);

        let dueClass = '';
        if (ce.cardPaid) dueClass = 'paid';
        else if (daysLeft <= 1) dueClass = 'today';
        else if (daysLeft <= 3) dueClass = 'soon';

        const catParts = Object.entries(ce.byCategory)
          .filter(([, amt]) => amt > 0.001)
          .map(([k, amt]) => `${SPLIT_LABELS[k] || k}: ${money(amt)}`);

        const itemsHtml = isOpen ? `
          <div class="items-drawer">
            ${ce.items.map(it => `
              <div class="expense-item">
                <div class="expense-item-left">
                  <div class="expense-desc">${escapeHtml(it.description)}</div>
                  <div class="expense-meta">
                    <span>${SPLIT_LABELS[it.splitType] || it.splitType}</span>
                    ${it.totalMonths > 1 ? `<span class="msi-badge">${it.monthNumber}/${it.totalMonths} MSI</span>` : ''}
                    <span>${formatDateShort(it.purchaseDate)}</span>
                  </div>
                </div>
                <div style="display:flex;align-items:center;gap:4px;">
                  <strong>${money(it.shareAmount)}</strong>
                  <button class="del-mini" data-del-expense="${it.expenseId}" title="Eliminar gasto completo">🗑</button>
                </div>
              </div>
            `).join('')}
          </div>
        ` : '';

        const statusBtn = ce.isOwner
          ? `<span class="due-chip">Titular</span>`
          : `<button class="check-pill ${ce.allPaid ? 'is-paid' : ''}"
               data-toggle-splits="${ce.splitIds.join(',')}"
               data-next-paid="${!ce.allPaid}">
               ${ce.allPaid ? '✓ Pagó' : 'Marcar pagó'}
             </button>`;

        return `
          <div class="card-subrow">
            <div class="card-subrow-top">
              <button class="card-meta-btn" data-expand-key="${escapeHtml(expandKey)}">
                <span class="card-dot" style="background:${escapeHtml(ce.card.color)}"></span>
                <div style="min-width:0">
                  <div class="card-title-line">
                    <span>${escapeHtml(ce.card.name)}</span>
                    <span class="due-chip ${dueClass}">${ce.cardPaid ? 'Pagada · ' : ''}${formatDateShort(ce.dueDate)}</span>
                    <span style="font-size:11px;color:var(--text-dim)">${isOpen ? '▲' : '▼'}</span>
                  </div>
                  <div class="cat-summary">${catParts.join(' · ')}</div>
                </div>
              </button>
              <div class="subrow-right">
                <span class="sub-amount ${ce.allPaid && !ce.isOwner ? 'paid-strike' : ''}">${money(ce.total)}</span>
                ${statusBtn}
              </div>
            </div>
            ${itemsHtml}
          </div>
        `;
      }).join('');

      return `
        <div class="panel">
          <div class="panel-header">
            <div class="person-ident">
              <div class="avatar ${person.isGuest ? 'guest' : ''}">${escapeHtml(initials)}</div>
              <div style="min-width:0">
                <div class="person-name">${escapeHtml(person.name)}</div>
                <div class="person-sub">
                  ${cardEntries.length} tarjeta${cardEntries.length === 1 ? '' : 's'}
                  ${person.pending > 0 ? ` · Falta ${money(person.pending)}` : ' · Al corriente'}
                </div>
              </div>
            </div>
            <div class="header-actions">
              <div class="amount-big">${money(person.total)}</div>
              <button class="wa-btn" data-copy-person="${escapeHtml(person.key)}">WhatsApp</button>
            </div>
          </div>
          <div class="card-rows">${subrowsHtml}</div>
        </div>
      `;
    };

    let html = fixedList.map(buildPersonCard).join('');
    if (guestList.length > 0) {
      html += `
        <div class="section-head">
          <h2>Invitados / Externos (${guestList.length})</h2>
        </div>
        ${guestList.map(buildPersonCard).join('')}
      `;
    }

    container.innerHTML = html;
    attachSummaryHandlers(container, byPerson);
  }

  function renderByCard(container, byCard) {
    const today = getTodayMexicoStr();
    const list = Object.values(byCard).sort((a, b) => a.dueDate.localeCompare(b.dueDate));

    container.innerHTML = list.map(entry => {
      const daysLeft = diffDays(entry.dueDate, today);
      let dueText = `Pagar antes del ${formatDateShort(entry.dueDate)}`;
      let dueClass = '';
      if (entry.isPaid) {
        dueText = `Pagada al banco · ${formatDateShort(entry.dueDate)}`;
        dueClass = 'paid';
      } else if (daysLeft < 0) {
        dueText = `Venció el ${formatDateShort(entry.dueDate)}`;
        dueClass = 'today';
      } else if (daysLeft === 0) {
        dueText = `Vence HOY (${formatDateShort(entry.dueDate)})`;
        dueClass = 'today';
      } else if (daysLeft <= 3) {
        dueText = `Vence en ${daysLeft}d (${formatDateShort(entry.dueDate)})`;
        dueClass = 'soon';
      }

      const pct = entry.othersTotal > 0 ? Math.round((entry.othersPaid / entry.othersTotal) * 100) : 100;
      const peopleArr = Object.values(entry.people).sort((a, b) => Number(b.isOwner) - Number(a.isOwner) || b.total - a.total);

      const peopleRows = peopleArr.map(p => `
        <div class="card-subrow">
          <div class="card-subrow-top">
            <div>
              <div style="font-weight:600;font-size:14px;">
                ${escapeHtml(p.name)}
                ${p.isGuest ? '<span class="due-chip" style="margin-left:4px">Invitado</span>' : ''}
              </div>
            </div>
            <div class="subrow-right">
              <span class="sub-amount ${p.allPaid && !p.isOwner ? 'paid-strike' : ''}">${money(p.total)}</span>
              ${p.isOwner
                ? '<span class="due-chip">Titular</span>'
                : `<button class="check-pill ${p.allPaid ? 'is-paid' : ''}"
                     data-toggle-splits="${p.splitIds.join(',')}"
                     data-next-paid="${!p.allPaid}">
                     ${p.allPaid ? '✓ Pagó' : 'Marcar pagó'}
                   </button>`
              }
            </div>
          </div>
        </div>
      `).join('');

      return `
        <div class="panel">
          <div class="credit-card-head" style="border-left-color:${escapeHtml(entry.card.color)}">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
              <div>
                <div style="font-size:17px;font-weight:700;">${escapeHtml(entry.card.name)}</div>
                <span class="due-chip ${dueClass}" style="display:inline-block;margin-top:4px;">${dueText}</span>
              </div>
              <div class="amount-big" style="font-size:20px;">${money(entry.total)}</div>
            </div>
            ${entry.othersTotal > 0 ? `
              <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted);margin-top:10px;">
                <span>Recaudado de otros: ${money(entry.othersPaid)} / ${money(entry.othersTotal)}</span>
                <span>${pct}%</span>
              </div>
              <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
            ` : ''}
            <button class="bank-pay-btn ${entry.isPaid ? 'paid' : ''}"
              data-toggle-card-paid="${entry.card.id}"
              data-due-date="${entry.dueDate}"
              data-next-paid="${!entry.isPaid}">
              ${entry.isPaid ? '✓ Tarjeta liquidada en el banco (alertas apagadas)' : 'Marcar tarjeta como pagada al banco'}
            </button>
          </div>
          <div class="card-rows">${peopleRows}</div>
        </div>
      `;
    }).join('');

    attachSummaryHandlers(container, null);
  }

  function attachSummaryHandlers(container, byPerson) {
    container.querySelectorAll('[data-expand-key]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.expandKey;
        if (state.expandedKeys.has(key)) state.expandedKeys.delete(key);
        else state.expandedKeys.add(key);
        renderSummary();
      });
    });

    container.querySelectorAll('[data-copy-person]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const person = byPerson?.[btn.dataset.copyPerson];
        if (!person) return;
        const cardEntries = Object.values(person.cards).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
        const mes = formatPeriodLong(state.selectedPeriod);
        const lines = [`Hola ${person.name}, así queda tu cuenta de ${mes}:`];
        cardEntries.forEach(ce => {
          const status = (!ce.isOwner && ce.allPaid) ? ' ✅ (pagado)' : '';
          lines.push(`• ${ce.card.name}: ${money(ce.total)} (antes del ${formatDateShort(ce.dueDate)})${status}`);
          const cats = Object.entries(ce.byCategory)
            .filter(([, amt]) => amt > 0.001)
            .map(([k, amt]) => `${SPLIT_LABELS[k] || k} ${money(amt)}`);
          if (cats.length > 0) lines.push(`   ↳ ${cats.join(' · ')}`);
        });
        lines.push(`Total: ${money(person.total)}`);
        const text = lines.join('\n');

        try {
          await navigator.clipboard.writeText(text);
          showToast(`Cuenta de ${person.name} copiada para WhatsApp`);
        } catch {
          prompt('Copia este resumen:', text);
        }
      });
    });

    container.querySelectorAll('[data-toggle-splits]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const ids = btn.dataset.toggleSplits.split(',').filter(Boolean);
        const nextPaid = btn.dataset.nextPaid === 'true';
        btn.disabled = true;
        const { error } = await sb
          .from('splits')
          .update({ is_paid: nextPaid, paid_at: nextPaid ? new Date().toISOString() : null })
          .in('id', ids);
        if (error) {
          showToast('Error al actualizar pago');
          btn.disabled = false;
          return;
        }
        showToast(nextPaid ? 'Pago registrado ✓' : 'Marcado como pendiente');
        await loadAllData();
      });
    });

    container.querySelectorAll('[data-toggle-card-paid]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const cardId = btn.dataset.toggleCardPaid;
        const dueDate = btn.dataset.dueDate;
        const nextPaid = btn.dataset.nextPaid === 'true';
        btn.disabled = true;
        const { error } = await sb
          .from('card_cycles')
          .upsert({
            card_id: cardId,
            billing_period: state.selectedPeriod,
            due_date: dueDate,
            is_paid: nextPaid,
            paid_at: nextPaid ? new Date().toISOString() : null
          }, { onConflict: 'card_id,billing_period' });
        if (error) {
          showToast('Error al actualizar estado de tarjeta');
          btn.disabled = false;
          return;
        }
        showToast(nextPaid ? 'Tarjeta marcada como pagada · Alertas apagadas ✓' : 'Tarjeta reabierta como pendiente');
        await loadAllData();
      });
    });

    container.querySelectorAll('[data-del-expense]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const expId = btn.dataset.delExpense;
        if (!confirm('¿Eliminar este gasto? Si era a MSI se borrarán todas sus mensualidades.')) return;
        const { error } = await sb.from('expenses').delete().eq('id', expId);
        if (error) {
          showToast('No se pudo eliminar el gasto');
          return;
        }
        showToast('Gasto eliminado');
        await loadAllData();
      });
    });
  }

  // ============================================================
  // TAB 2: POR CLASIFICAR (APPLE PAY INBOX)
  // ============================================================
  function renderInbox() {
    const container = document.getElementById('inboxContent');
    const cardMap = getCardMap();

    if (state.pendingTx.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-title">Todo clasificado ✨</span>
          Cuando tú o Mich paguen con Apple Pay, el cargo caerá aquí solito con monto, comercio y tarjeta listos para asignar en 2 toques.
        </div>
      `;
      return;
    }

    container.innerHTML = state.pendingTx.map(tx => {
      const matched = tx.matched_card_id ? cardMap[tx.matched_card_id] : null;
      const cardBadge = matched
        ? `<span class="due-chip" style="border:1px solid ${escapeHtml(matched.color)};color:#fff">${escapeHtml(matched.name)}</span>`
        : `<span class="due-chip">${escapeHtml(tx.raw_card_name || 'Elegir tarjeta')}</span>`;

      return `
        <div class="pending-card">
          <div class="pending-top">
            <div>
              <div style="font-size:15.5px;font-weight:700">${escapeHtml(tx.merchant)}</div>
              <div style="margin-top:5px;display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                ${cardBadge}
                <span style="font-size:12px;color:var(--text-muted)">${formatDateShort(tx.purchase_date)}</span>
              </div>
            </div>
            <div class="amount-big">${moneyExact(tx.amount)}</div>
          </div>
          <div class="pending-actions">
            <button class="btn btn-primary btn-sm" style="flex:1" data-classify-tx="${tx.id}">Clasificar gasto</button>
            <button class="btn btn-secondary btn-sm" data-dismiss-tx="${tx.id}">Descartar</button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-classify-tx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tx = state.pendingTx.find(t => t.id === btn.dataset.classifyTx);
        if (tx) openExpenseModal(tx);
      });
    });

    container.querySelectorAll('[data-dismiss-tx]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.dismissTx;
        const { error } = await sb
          .from('pending_transactions')
          .update({ status: 'dismissed' })
          .eq('id', id);
        if (!error) {
          showToast('Movimiento descartado');
          await loadAllData();
        }
      });
    });
  }

  // ============================================================
  // TAB 3: MESES SIN INTERESES (DEDICADA)
  // ============================================================
  function renderMsiList() {
    const container = document.getElementById('msiList');
    const cardMap = getCardMap();
    const curPeriod = getTodayMexicoStr().slice(0, 7);

    const count = state.activeMsiExpenses.length;
    document.getElementById('msiCountText').textContent = `${count} activo${count === 1 ? '' : 's'}`;

    let totalMonthly = 0;
    let totalRemaining = 0;

    state.activeMsiExpenses.forEach(exp => {
      const insts = exp.installments || [];
      const monthly = Number(insts[0]?.amount || (exp.total_amount / exp.total_months));
      totalMonthly += monthly;
      insts.forEach(i => {
        if (i.billing_period >= curPeriod) totalRemaining += Number(i.amount || 0);
      });
    });

    document.getElementById('kpiMsiMonthly').textContent = money(totalMonthly);
    document.getElementById('kpiMsiRemaining').textContent = money(totalRemaining);

    if (count === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-title">Sin compras a MSI activas</span>
          Cuando registres una compra a 3, 6, 9, 12 o más meses con el botón <strong>+</strong>, aquí verás su barra de avance y cuánto te falta por liquidar.
        </div>
      `;
      return;
    }

    container.innerHTML = state.activeMsiExpenses.map(exp => {
      const card = cardMap[exp.card_id];
      const insts = (exp.installments || []).slice().sort((a, b) => a.month_number - b.month_number);
      const passed = insts.filter(i => i.billing_period <= curPeriod).length;
      const remainingAmt = insts
        .filter(i => i.billing_period >= curPeriod)
        .reduce((acc, i) => acc + Number(i.amount || 0), 0);
      const last = insts[insts.length - 1];
      const monthly = insts[0]?.amount || (exp.total_amount / exp.total_months);
      const pct = Math.min(100, Math.round((Math.max(1, passed) / exp.total_months) * 100));

      return `
        <div class="panel" style="padding:14px 15px;border-left:4px solid ${escapeHtml(card?.color || '#3b82f6')}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div style="min-width:0">
              <div style="font-weight:700;font-size:15px;">${escapeHtml(exp.description)}</div>
              <div style="font-size:12px;color:var(--text-muted);margin-top:3px;">
                ${escapeHtml(card?.name || '')} · ${SPLIT_LABELS[exp.split_type] || exp.split_type} · Cuota ${Math.max(1, passed)}/${exp.total_months}
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
                Restan ${money(remainingAmt)} · Termina ${last ? formatPeriodLong(last.billing_period) : ''}
              </div>
            </div>
            <div style="text-align:right;flex-shrink:0">
              <div style="font-weight:700;font-size:15px;color:#93c5fd">${money(monthly)}/mes</div>
              <div style="font-size:11.5px;color:var(--text-muted)">Total ${money(exp.total_amount)}</div>
              <button class="del-mini" data-del-msi="${exp.id}" title="Eliminar MSI" style="margin-top:2px">🗑</button>
            </div>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%;background:${escapeHtml(card?.color || '#3b82f6')}"></div></div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-del-msi]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('¿Eliminar esta compra a MSI y todas sus mensualidades?')) return;
        const { error } = await sb.from('expenses').delete().eq('id', btn.dataset.delMsi);
        if (!error) {
          showToast('Compra a MSI eliminada');
          await loadAllData();
        }
      });
    });
  }

  // ============================================================
  // TAB 4: TARJETAS Y AJUSTES
  // ============================================================
  function renderCardsManage() {
    const container = document.getElementById('cardsManageList');
    const personMap = getPersonMap();

    container.innerHTML = state.cards.map(c => {
      const ownerName = personMap[c.owner_id]?.name || 'Titular';
      return `
        <div class="panel" style="padding:13px 15px;opacity:${c.is_active ? 1 : 0.55}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
            <div style="display:flex;align-items:center;gap:10px;">
              <span class="card-dot" style="width:14px;height:14px;border-radius:4px;background:${escapeHtml(c.color)}"></span>
              <div>
                <div style="font-weight:700;font-size:15px;">
                  ${escapeHtml(c.name)} ${!c.is_active ? '<span class="due-chip">Archivada</span>' : ''}
                </div>
                <div style="font-size:12px;color:var(--text-muted)">
                  Titular: ${escapeHtml(ownerName)} · Corte día ${c.cut_day} · Pago día ${c.due_day}
                </div>
              </div>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-secondary btn-sm" data-edit-card="${c.id}">Editar</button>
              <button class="btn btn-secondary btn-sm" data-toggle-card-active="${c.id}" data-next-active="${!c.is_active}">
                ${c.is_active ? 'Quitar' : 'Activar'}
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-edit-card]').forEach(btn => {
      btn.addEventListener('click', () => {
        const card = state.cards.find(c => c.id === btn.dataset.editCard);
        if (card) openCardModal(card);
      });
    });

    container.querySelectorAll('[data-toggle-card-active]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.toggleCardActive;
        const nextActive = btn.dataset.nextActive === 'true';
        const { error } = await sb.from('cards').update({ is_active: nextActive }).eq('id', id);
        if (!error) {
          showToast(nextActive ? 'Tarjeta reactivada' : 'Tarjeta archivada (se conserva su historial)');
          await loadAllData();
        }
      });
    });
  }

  // ============================================================
  // EXPENSE MODAL (NEW & CLASSIFY APPLE PAY)
  // ============================================================
  function openExpenseModal(pendingTx = null) {
    const activeCards = state.cards.filter(c => c.is_active);
    if (activeCards.length === 0) {
      showToast('Primero agrega al menos una tarjeta activa');
      return;
    }

    document.getElementById('expenseError').classList.add('hidden');
    document.getElementById('expenseModalTitle').textContent = pendingTx ? 'Clasificar pago Apple Pay' : 'Nuevo gasto';
    document.getElementById('expPendingId').value = pendingTx ? pendingTx.id : '';
    document.getElementById('expAmount').value = pendingTx ? Number(pendingTx.amount).toFixed(2) : '';
    document.getElementById('expDesc').value = pendingTx ? pendingTx.merchant : '';
    document.getElementById('expDate').value = pendingTx ? pendingTx.purchase_date : getTodayMexicoStr();
    document.getElementById('expMonths').value = '1';

    state.expCardId = (pendingTx?.matched_card_id && activeCards.some(c => c.id === pendingTx.matched_card_id))
      ? pendingTx.matched_card_id
      : activeCards[0].id;

    state.expSplitType = 'familiar';
    state.expPersonalPersonId = state.people[0]?.id || null;
    state.customMode = 'equal';

    const mich = state.people.find(p => p.slug === 'mich') || state.people[0];
    const edu = state.people.find(p => p.slug === 'eduardo') || state.people[1];
    state.customParticipants = [];
    if (mich) state.customParticipants.push({ key: `p:${mich.id}`, person_id: mich.id, guest_name: null, label: mich.name, exactAmount: '', isPaidNow: false });
    if (edu) state.customParticipants.push({ key: `p:${edu.id}`, person_id: edu.id, guest_name: null, label: edu.name, exactAmount: '', isPaidNow: false });

    document.getElementById('recentGuestsList').innerHTML = state.recentGuestNames
      .map(n => `<option value="${escapeHtml(n)}"></option>`).join('');

    renderExpenseCardPills();
    updateSplitTypeUI();
    updateCyclePreview();

    document.getElementById('expenseModal').classList.remove('hidden');
    if (!pendingTx) setTimeout(() => document.getElementById('expAmount').focus(), 100);
  }

  function renderExpenseCardPills() {
    const activeCards = state.cards.filter(c => c.is_active);
    const box = document.getElementById('expCardPills');
    box.innerHTML = activeCards.map(c => `
      <button type="button" class="choice-pill ${c.id === state.expCardId ? 'active' : ''}" data-pick-card="${c.id}">
        <span class="card-dot" style="background:${escapeHtml(c.color)}"></span>
        <span>${escapeHtml(c.name)}</span>
      </button>
    `).join('');
    box.querySelectorAll('[data-pick-card]').forEach(b => {
      b.addEventListener('click', () => {
        state.expCardId = b.dataset.pickCard;
        renderExpenseCardPills();
        updateCyclePreview();
      });
    });
  }

  function updateCyclePreview() {
    const card = state.cards.find(c => c.id === state.expCardId);
    const dateStr = document.getElementById('expDate').value || getTodayMexicoStr();
    const months = parseInt(document.getElementById('expMonths').value, 10) || 1;
    const amt = parseFloat(document.getElementById('expAmount').value) || 0;
    const box = document.getElementById('cyclePreview');

    if (!card) { box.textContent = ''; return; }
    const sched = computeInstallmentSchedule(dateStr, card.cut_day, card.due_day, months);
    const first = sched[0];
    const last = sched[sched.length - 1];

    if (months === 1) {
      box.textContent = `📅 Entra al pago de ${formatPeriodLong(first.billing_period)} · Límite: ${formatDateShort(first.due_date)}`;
    } else {
      const perMonth = amt > 0 ? ` (${moneyExact(amt / months)}/mes)` : '';
      box.textContent = `📅 ${months} MSI${perMonth}: de ${formatPeriodLong(first.billing_period)} a ${formatPeriodLong(last.billing_period)}`;
    }
  }

  function updateSplitTypeUI() {
    document.querySelectorAll('#expenseForm .split-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.split === state.expSplitType);
    });
    document.getElementById('personalPickerBox').classList.toggle('hidden', state.expSplitType !== 'personal');
    document.getElementById('customSplitBox').classList.toggle('hidden', state.expSplitType !== 'custom');

    if (state.expSplitType === 'personal') renderPersonalPills();
    if (state.expSplitType === 'custom') renderCustomSplitUI();
  }

  function renderPersonalPills() {
    const box = document.getElementById('personalPersonPills');
    box.innerHTML = state.people.map(p => `
      <button type="button" class="choice-pill ${p.id === state.expPersonalPersonId ? 'active' : ''}" data-pick-personal="${p.id}">
        ${escapeHtml(p.name)}
      </button>
    `).join('');
    box.querySelectorAll('[data-pick-personal]').forEach(b => {
      b.addEventListener('click', () => {
        state.expPersonalPersonId = b.dataset.pickPersonal;
        renderPersonalPills();
      });
    });
  }

  function renderCustomSplitUI() {
    document.getElementById('customCountLabel').textContent = `${state.customParticipants.length} / 20`;
    document.getElementById('customModeEqualBtn').classList.toggle('active', state.customMode === 'equal');
    document.getElementById('customModeExactBtn').classList.toggle('active', state.customMode === 'exact');

    const fixedBox = document.getElementById('customFixedPills');
    fixedBox.innerHTML = state.people.map(p => {
      const selected = state.customParticipants.some(x => x.person_id === p.id);
      return `
        <button type="button" class="choice-pill ${selected ? 'active' : ''}" data-toggle-fixed="${p.id}">
          ${selected ? '✓ ' : ''}${escapeHtml(p.name)}
        </button>
      `;
    }).join('');

    fixedBox.querySelectorAll('[data-toggle-fixed]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.toggleFixed;
        const idx = state.customParticipants.findIndex(x => x.person_id === pid);
        if (idx >= 0) {
          state.customParticipants.splice(idx, 1);
        } else {
          if (state.customParticipants.length >= 20) {
            showToast('Máximo 20 personas');
            return;
          }
          const person = state.people.find(p => p.id === pid);
          state.customParticipants.push({
            key: `p:${pid}`,
            person_id: pid,
            guest_name: null,
            label: person.name,
            exactAmount: '',
            isPaidNow: false
          });
        }
        renderCustomSplitUI();
      });
    });

    const listBox = document.getElementById('customParticipantsList');
    const card = state.cards.find(c => c.id === state.expCardId);
    const totalAmt = parseFloat(document.getElementById('expAmount').value) || 0;
    const perPerson = state.customParticipants.length > 0 ? totalAmt / state.customParticipants.length : 0;

    listBox.innerHTML = state.customParticipants.map((pt, idx) => {
      const isOwner = pt.person_id && card && pt.person_id === card.owner_id;
      return `
        <div class="participant-row" data-pidx="${idx}">
          ${pt.person_id
            ? `<div style="flex:1;font-size:13.5px;font-weight:600">${escapeHtml(pt.label)}</div>`
            : `<input type="text" list="recentGuestsList" value="${escapeHtml(pt.guest_name || '')}" placeholder="Nombre del amigo" data-guest-input="${idx}" />`
          }
          ${state.customMode === 'exact'
            ? `<input type="number" step="0.01" min="0" inputmode="decimal" class="participant-amount-input" value="${escapeHtml(pt.exactAmount)}" placeholder="0.00" data-exact-input="${idx}" />`
            : `<span style="font-size:13px;font-weight:600;color:#93c5fd;min-width:64px;text-align:right">${moneyExact(perPerson)}</span>`
          }
          ${!isOwner ? `
            <label class="paid-now-label" title="Ya me transfirió">
              <input type="checkbox" ${pt.isPaidNow ? 'checked' : ''} data-paidnow="${idx}" />
              Pagó
            </label>
          ` : ''}
          <button type="button" class="del-mini" data-remove-part="${idx}" title="Quitar">✕</button>
        </div>
      `;
    }).join('');

    listBox.querySelectorAll('[data-guest-input]').forEach(inp => {
      inp.addEventListener('input', () => {
        state.customParticipants[Number(inp.dataset.guestInput)].guest_name = inp.value;
      });
    });

    listBox.querySelectorAll('[data-exact-input]').forEach(inp => {
      inp.addEventListener('input', () => {
        state.customParticipants[Number(inp.dataset.exactInput)].exactAmount = inp.value;
        updateCustomBalanceInfo();
      });
    });

    listBox.querySelectorAll('[data-paidnow]').forEach(chk => {
      chk.addEventListener('change', () => {
        state.customParticipants[Number(chk.dataset.paidnow)].isPaidNow = chk.checked;
      });
    });

    listBox.querySelectorAll('[data-remove-part]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.customParticipants.splice(Number(btn.dataset.removePart), 1);
        renderCustomSplitUI();
      });
    });

    updateCustomBalanceInfo();
  }

  function updateCustomBalanceInfo() {
    const info = document.getElementById('customBalanceInfo');
    if (state.expSplitType !== 'custom') return;
    const totalCents = Math.round((parseFloat(document.getElementById('expAmount').value) || 0) * 100);

    if (state.customMode === 'equal') {
      const n = state.customParticipants.length;
      info.style.color = 'var(--text-muted)';
      info.textContent = n > 0
        ? `Se divide en partes iguales entre ${n} persona${n === 1 ? '' : 's'} (ajuste automático al centavo).`
        : 'Agrega al menos 1 persona.';
      return;
    }

    const sumCents = state.customParticipants.reduce(
      (acc, pt) => acc + Math.round((parseFloat(pt.exactAmount) || 0) * 100), 0
    );
    const diff = totalCents - sumCents;
    if (diff === 0 && totalCents > 0) {
      info.style.color = 'var(--green)';
      info.textContent = '✓ Los montos cuadran exacto con el total.';
    } else if (diff > 0) {
      info.style.color = 'var(--amber)';
      info.textContent = `Faltan ${moneyExact(diff / 100)} por asignar.`;
    } else {
      info.style.color = 'var(--red)';
      info.textContent = `Te pasaste por ${moneyExact(Math.abs(diff) / 100)}.`;
    }
  }

  async function handleSaveExpense(e) {
    e.preventDefault();
    const errBox = document.getElementById('expenseError');
    errBox.classList.add('hidden');

    const totalAmount = parseFloat(document.getElementById('expAmount').value);
    const description = document.getElementById('expDesc').value.trim();
    const purchaseDate = document.getElementById('expDate').value;
    const totalMonths = parseInt(document.getElementById('expMonths').value, 10) || 1;
    const pendingId = document.getElementById('expPendingId').value || null;
    const card = state.cards.find(c => c.id === state.expCardId);

    if (!card || !description || !(totalAmount > 0)) {
      errBox.textContent = 'Completa monto, concepto y tarjeta.';
      errBox.classList.remove('hidden');
      return;
    }

    let participants = [];
    if (state.expSplitType === 'familiar') {
      participants = state.people.filter(p => p.is_family).map(p => ({
        person_id: p.id, guest_name: null, isPaidNow: false
      }));
    } else if (state.expSplitType === 'pareja') {
      participants = state.people.filter(p => p.is_couple).map(p => ({
        person_id: p.id, guest_name: null, isPaidNow: false
      }));
    } else if (state.expSplitType === 'personal') {
      if (!state.expPersonalPersonId) {
        errBox.textContent = 'Selecciona de quién es el gasto.';
        errBox.classList.remove('hidden');
        return;
      }
      participants = [{ person_id: state.expPersonalPersonId, guest_name: null, isPaidNow: false }];
    } else {
      if (state.customParticipants.length === 0 || state.customParticipants.length > 20) {
        errBox.textContent = 'Elige entre 1 y 20 personas.';
        errBox.classList.remove('hidden');
        return;
      }
      participants = state.customParticipants.map((pt, i) => ({
        person_id: pt.person_id || null,
        guest_name: pt.person_id ? null : (normalizeGuestName(pt.guest_name) || `Invitado ${i + 1}`),
        exactCents: Math.round((parseFloat(pt.exactAmount) || 0) * 100),
        isPaidNow: Boolean(pt.isPaidNow)
      }));

      if (state.customMode === 'exact') {
        const totalCents = Math.round(totalAmount * 100);
        const sumCents = participants.reduce((acc, p) => acc + p.exactCents, 0);
        if (sumCents !== totalCents) {
          errBox.textContent = `Los montos exactos (${moneyExact(sumCents / 100)}) deben sumar exactamente ${moneyExact(totalAmount)}.`;
          errBox.classList.remove('hidden');
          return;
        }
      }
    }

    const saveBtn = document.getElementById('saveExpenseBtn');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Guardando...';

    try {
      const { data: expData, error: expErr } = await sb
        .from('expenses')
        .insert({
          card_id: card.id,
          description,
          total_amount: Number(totalAmount.toFixed(2)),
          purchase_date: purchaseDate,
          split_type: state.expSplitType,
          total_months: totalMonths
        })
        .select('id')
        .single();

      if (expErr) throw expErr;

      const totalCents = Math.round(totalAmount * 100);
      const instCentsArr = splitCentsEqually(totalCents, totalMonths, 0);
      const schedule = computeInstallmentSchedule(purchaseDate, card.cut_day, card.due_day, totalMonths);

      const instRows = schedule.map((s, idx) => ({
        expense_id: expData.id,
        card_id: card.id,
        month_number: s.month_number,
        amount: Number((instCentsArr[idx] / 100).toFixed(2)),
        billing_period: s.billing_period,
        due_date: s.due_date
      }));

      const { data: insertedInsts, error: instErr } = await sb
        .from('installments')
        .insert(instRows)
        .select('id, month_number, amount')
        .order('month_number', { ascending: true });

      if (instErr) throw instErr;

      const ownerIdx = participants.findIndex(p => p.person_id === card.owner_id);
      const remIdx = ownerIdx >= 0 ? ownerIdx : 0;

      let exactMatrix = null;
      if (state.expSplitType === 'custom' && state.customMode === 'exact') {
        exactMatrix = participants.map(p => splitCentsEqually(p.exactCents, totalMonths, 0));
      }

      const splitRows = [];
      insertedInsts.forEach((inst, mIdx) => {
        const instCents = instCentsArr[mIdx];
        let sharesCents;

        if (exactMatrix) {
          sharesCents = exactMatrix.map(row => row[mIdx]);
          const sumNow = sharesCents.reduce((a, b) => a + b, 0);
          const diff = instCents - sumNow;
          if (diff !== 0) sharesCents[remIdx] += diff;
        } else {
          sharesCents = splitCentsEqually(instCents, participants.length, remIdx);
        }

        participants.forEach((pt, pIdx) => {
          const shareAmt = Number((sharesCents[pIdx] / 100).toFixed(2));
          if (shareAmt <= 0 && state.customMode === 'exact') return;
          const paidNow = mIdx === 0 && pt.isPaidNow;
          splitRows.push({
            installment_id: inst.id,
            person_id: pt.person_id,
            guest_name: pt.guest_name,
            amount: shareAmt,
            is_paid: paidNow,
            paid_at: paidNow ? new Date().toISOString() : null
          });
        });
      });

      const { error: splitErr } = await sb.from('splits').insert(splitRows);
      if (splitErr) throw splitErr;

      if (pendingId) {
        await sb.from('pending_transactions').update({ status: 'classified' }).eq('id', pendingId);
      }

      document.getElementById('expenseModal').classList.add('hidden');
      state.selectedPeriod = schedule[0].billing_period;
      updateMonthHeader();
      showToast(totalMonths > 1 ? `Guardado a ${totalMonths} MSI ✓` : 'Gasto guardado ✓');
      await loadAllData();
    } catch (err) {
      console.error(err);
      errBox.textContent = 'Error al guardar: ' + (err.message || 'intenta de nuevo');
      errBox.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Guardar gasto';
    }
  }

  // ============================================================
  // CARD MODAL (ADD / EDIT)
  // ============================================================
  function openCardModal(card = null) {
    document.getElementById('cardModalTitle').textContent = card ? `Editar ${card.name}` : 'Nueva tarjeta';
    document.getElementById('cardEditId').value = card ? card.id : '';
    document.getElementById('cardName').value = card ? card.name : '';
    document.getElementById('cardWalletMatch').value = card ? (card.wallet_match || '') : '';
    document.getElementById('cardCutDay').value = card ? card.cut_day : 15;
    document.getElementById('cardDueDay').value = card ? card.due_day : 5;

    const ownerSel = document.getElementById('cardOwner');
    const owners = state.people.filter(p => p.is_couple);
    const ownerPool = owners.length > 0 ? owners : state.people;
    ownerSel.innerHTML = ownerPool.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
    ownerSel.value = card ? card.owner_id : (ownerPool[0]?.id || '');

    state.cardColor = card ? card.color : CARD_COLORS[0];
    renderCardSwatches();
    document.getElementById('cardModal').classList.remove('hidden');
  }

  function renderCardSwatches() {
    const box = document.getElementById('cardColorSwatches');
    box.innerHTML = CARD_COLORS.map(c => `
      <button type="button" class="swatch ${c === state.cardColor ? 'active' : ''}" style="background:${c}" data-swatch="${c}"></button>
    `).join('');
    box.querySelectorAll('[data-swatch]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.cardColor = btn.dataset.swatch;
        renderCardSwatches();
      });
    });
  }

  async function handleSaveCard(e) {
    e.preventDefault();
    const editId = document.getElementById('cardEditId').value;
    const payload = {
      name: document.getElementById('cardName').value.trim(),
      wallet_match: document.getElementById('cardWalletMatch').value.trim() || null,
      owner_id: document.getElementById('cardOwner').value,
      cut_day: parseInt(document.getElementById('cardCutDay').value, 10),
      due_day: parseInt(document.getElementById('cardDueDay').value, 10),
      color: state.cardColor
    };

    const btn = document.getElementById('saveCardBtn');
    btn.disabled = true;
    try {
      const res = editId
        ? await sb.from('cards').update(payload).eq('id', editId)
        : await sb.from('cards').insert(payload);
      if (res.error) throw res.error;
      document.getElementById('cardModal').classList.add('hidden');
      showToast(editId ? 'Tarjeta actualizada ✓' : 'Tarjeta agregada ✓');
      await loadAllData();
    } catch (err) {
      showToast('Error: ' + (err.message || 'no se pudo guardar'));
    } finally {
      btn.disabled = false;
    }
  }

  // ============================================================
  // GLOBAL EVENT BINDINGS
  // ============================================================
  function updateSummaryModeButtons() {
    document.getElementById('modePersonBtn').classList.toggle('active', state.summaryMode === 'person');
    document.getElementById('modeCardBtn').classList.toggle('active', state.summaryMode === 'card');
  }

  function bindGlobalEvents() {
    document.getElementById('setupForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = document.getElementById('cfgUrl').value.trim();
      const key = document.getElementById('cfgKey').value.trim();
      localStorage.setItem('finanzas_sb_url', url);
      localStorage.setItem('finanzas_sb_key', key);
      initSupabaseClient(url, key);
      sb.auth.onAuthStateChange((event, session) => {
        if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session?.user) {
          triggerEnterApp(session.user);
        } else if (event === 'SIGNED_OUT') {
          appEnteredForUserId = null;
          currentUser = null;
          showScreen('loginScreen');
        }
      });
      showScreen('loginScreen');
    });

    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = document.getElementById('loginError');
      errEl.classList.add('hidden');
      const btn = document.getElementById('loginSubmitBtn');
      btn.disabled = true;
      btn.textContent = 'Entrando...';

      const email = document.getElementById('loginEmail').value.trim();
      const password = document.getElementById('loginPass').value;
      const { error } = await sb.auth.signInWithPassword({ email, password });

      btn.disabled = false;
      btn.textContent = 'Entrar';
      if (error) {
        errEl.textContent = 'Correo o contraseña incorrectos.';
        errEl.classList.remove('hidden');
      }
    });

    document.getElementById('logoutBtn').addEventListener('click', async () => {
      await sb.auth.signOut();
    });

    document.getElementById('prevMonthBtn').addEventListener('click', async () => {
      state.selectedPeriod = shiftPeriod(state.selectedPeriod, -1);
      updateMonthHeader();
      await loadAllData();
    });

    document.getElementById('nextMonthBtn').addEventListener('click', async () => {
      state.selectedPeriod = shiftPeriod(state.selectedPeriod, 1);
      updateMonthHeader();
      await loadAllData();
    });

    document.getElementById('refreshBtn').addEventListener('click', loadAllData);

    document.getElementById('modePersonBtn').addEventListener('click', () => {
      state.summaryMode = 'person';
      updateSummaryModeButtons();
      renderSummary();
    });
    document.getElementById('modeCardBtn').addEventListener('click', () => {
      state.summaryMode = 'card';
      updateSummaryModeButtons();
      renderSummary();
    });

    // Bottom tabs (all 4 tabs!)
    const ALL_TABS = ['tabSummary', 'tabInbox', 'tabMsi', 'tabCards'];
    document.querySelectorAll('.nav-item[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        state.activeTab = target;
        ALL_TABS.forEach(t => {
          document.getElementById(t).classList.toggle('hidden', t !== target);
        });
        document.querySelectorAll('.nav-item[data-tab]').forEach(b => {
          b.classList.toggle('active', b.dataset.tab === target);
        });
      });
    });

    document.getElementById('openAddExpenseBtn').addEventListener('click', () => openExpenseModal(null));
    document.getElementById('closeExpenseModal').addEventListener('click', () => {
      document.getElementById('expenseModal').classList.add('hidden');
    });
    document.getElementById('expenseModal').addEventListener('click', (e) => {
      if (e.target.id === 'expenseModal') document.getElementById('expenseModal').classList.add('hidden');
    });
    document.getElementById('expenseForm').addEventListener('submit', handleSaveExpense);

    ['expAmount', 'expDate', 'expMonths'].forEach(id => {
      document.getElementById(id).addEventListener('input', () => {
        updateCyclePreview();
        if (state.expSplitType === 'custom') renderCustomSplitUI();
      });
    });

    document.querySelectorAll('#expenseForm .split-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.expSplitType = btn.dataset.split;
        updateSplitTypeUI();
      });
    });

    document.getElementById('customModeEqualBtn').addEventListener('click', () => {
      state.customMode = 'equal';
      renderCustomSplitUI();
    });
    document.getElementById('customModeExactBtn').addEventListener('click', () => {
      state.customMode = 'exact';
      renderCustomSplitUI();
    });
    document.getElementById('addGuestBtn').addEventListener('click', () => {
      if (state.customParticipants.length >= 20) {
        showToast('Máximo 20 personas');
        return;
      }
      const guestNum = state.customParticipants.filter(p => !p.person_id).length + 1;
      state.customParticipants.push({
        key: `g:${Date.now()}_${guestNum}`,
        person_id: null,
        guest_name: `Invitado ${guestNum}`,
        exactAmount: '',
        isPaidNow: false
      });
      renderCustomSplitUI();
    });

    document.getElementById('openAddCardBtn').addEventListener('click', () => openCardModal(null));
    document.getElementById('closeCardModal').addEventListener('click', () => {
      document.getElementById('cardModal').classList.add('hidden');
    });
    document.getElementById('cardModal').addEventListener('click', (e) => {
      if (e.target.id === 'cardModal') document.getElementById('cardModal').classList.add('hidden');
    });
    document.getElementById('cardForm').addEventListener('submit', handleSaveCard);

    const runAlertTest = async (slug) => {
      const secret = document.getElementById('testSecretInput').value.trim();
      const out = document.getElementById('testAlertOutput');
      if (!secret) {
        showToast('Escribe tu shortcut_secret para probar');
        return;
      }
      out.classList.remove('hidden');
      out.textContent = 'Consultando Supabase...';
      const { data, error } = await sb.rpc('fn_check_daily_alerts', {
        p_secret: secret,
        p_user_slug: slug
      });
      out.textContent = error
        ? JSON.stringify(error, null, 2)
        : JSON.stringify(data, null, 2);
    };

    document.getElementById('testAlertMichBtn').addEventListener('click', () => runAlertTest('mich'));
    document.getElementById('testAlertEduBtn').addEventListener('click', () => runAlertTest('eduardo'));
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
