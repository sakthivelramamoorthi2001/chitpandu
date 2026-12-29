const $ = selector => document.querySelector(selector);
const money = value => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(Number(value));
const prettyDate = value => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${value}T00:00:00`));
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const configuredApiUrl = String(window.CHITPANDU_API_BASE_URL || '').trim();
const apiBaseUrl = configuredApiUrl ? new URL(configuredApiUrl).origin : '';
const emptyDetail = $('#member-detail').innerHTML;
let token = '';
let users = [];
let plans = [];
let selectedId = null;
let selectedChitId = null;
let selectedChits = [];
let publicChits = [];
let selectedPublicChitId = null;
let detailVersion = 0;
let isAdmin = false;
let snackbarTimer;

function notice(message, error = false) {
  const element = $('#notice');
  element.textContent = message;
  element.classList.toggle('error', error);
  element.hidden = false;
  const dialog = document.querySelector('dialog[open]');
  if (dialog && error) {
    let alert = dialog.querySelector('[data-dialog-error]');
    if (!alert) {
      alert = document.createElement('div');
      alert.dataset.dialogError = '';
      alert.className = 'notice error';
      alert.setAttribute('role', 'alert');
      dialog.querySelector('form').prepend(alert);
    }
    alert.textContent = message;
    alert.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } else if (error) element.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function clearNotice() {
  $('#notice').hidden = true;
  for (const alert of document.querySelectorAll('[data-dialog-error]')) alert.remove();
}
function showSnackbar(message) {
  const element = $('#snackbar');
  element.textContent = message;
  element.hidden = false;
  clearTimeout(snackbarTimer);
  snackbarTimer = setTimeout(() => { element.hidden = true; }, 3200);
}
function showView(name) {
  for (const view of ['loading', 'login-view', 'admin-view', 'public-view', 'error-view']) {
    $(`#${view}`).hidden = view !== name;
  }
  $('#logout').hidden = name !== 'admin-view';
}
function clearSession() {
  token = '';
  try { localStorage.removeItem('chitpandu.admin'); }
  catch { notice('Browser storage is unavailable. Close this tab to end your session.', true); }
  detailVersion++;
  selectedId = null;
selectedChitId = null;
  selectedChits = [];
  users = [];
  $('#members-list').replaceChildren();
  $('#member-detail').innerHTML = emptyDetail;
  $('.workspace-grid').classList.remove('member-selected');
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  showView('login-view');
}
async function api(path, options = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers }
  });
  let result;
  try { result = await response.json(); }
  catch { throw new Error('The server returned an unexpected response. Please try again.'); }
  if (!response.ok) {
    if (response.status === 401 && token) clearSession();
const error = new Error(result.error || 'Request failed.');
error.status = response.status;
throw error;
  }
  return result;
}
async function busy(button, action) {
  if (button.disabled) return;
  button.disabled = true;
  clearNotice();
  try { await action(); }
  catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
}
const initials = name => name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
function renderMembers() {
  const query = $('#search').value.toLowerCase().trim();
  const filtered = users.filter(user =>
    user.name.toLowerCase().includes(query) ||
    user.phone.includes(query) ||
    (user.chits || []).some(chit => chit.name.toLowerCase().includes(query))
  );
  $('#list-count').textContent = users.length;
  const rows = filtered.map(user => {
    const chits = user.chits || [];
    const kinds = [...new Set(chits.map(chit =>
      chit.plan_type === 'cash' ? 'Cash' : chit.plan_type === 'product' ? 'Products' : 'Legacy'
    ))];
    const countLabel = `${chits.length} ${chits.length === 1 ? 'chit' : 'chits'}`;
    const summary = chits.length ? `<span class="member-summary">${escapeHtml(`${countLabel} · ${kinds.join(', ')}`)}</span>` : '';
    const selected = user.id === selectedId;
    return `<button class="member-row ${selected ? 'selected' : ''}" data-member="${user.id}" aria-pressed="${selected}">
      <span class="avatar">${escapeHtml(initials(user.name))}</span><span class="member-copy"><strong>${escapeHtml(user.name)}</strong><small>+${escapeHtml(user.phone)}${Number(user.is_demo) ? ' · DEMO' : ''}</small>${summary}</span><span class="arrow" aria-hidden="true">&rsaquo;</span>
    </button>`;
  }).join('');
  $('#members-list').innerHTML = rows || (users.length
    ? '<div class="empty-small">No matching members.</div>'
    : '<div class="empty-small empty-members"><span>No members yet. Add your first member to get started.</span><button class="button primary" type="button" data-add-member>+ Add member</button></div>');
}
async function loadUsers() {
  users = await api('/api/admin/users');
  renderMembers();
}
function todayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
function renderPlanOptions() {
  const options = plans.map(plan => `<option value="${plan.id}">${escapeHtml(plan.name)} · ${money(plan.monthly_amount)}/month · ${plan.duration_months} months</option>`).join('');
  for (const [selector, previewSelector] of [['#user-plan', '#user-plan-preview'], ['#chit-plan', '#chit-plan-preview']]) {
    const select = $(selector);
    const selected = select.value;
    select.innerHTML = options || '<option value="">No plans configured</option>';
    if (plans.some(plan => String(plan.id) === selected)) select.value = selected;
    renderPlanPreview(select.value, previewSelector);
  }
}
function renderPlanPreview(planId, targetSelector) {
  const target = $(targetSelector);
  const plan = plans.find(item => String(item.id) === String(planId));
  if (!plan) { target.innerHTML = ''; return; }
  const benefit = plan.plan_type === 'cash'
    ? `Cash payout: ${money(Number(plan.monthly_amount) * Number(plan.duration_months) + Number(plan.cash_bonus))} (includes ${money(plan.cash_bonus)} return).`
    : `Month ${plan.duration_months} bundle: ${plan.items.map(item => `${escapeHtml(item.name)} · ${escapeHtml(item.quantity)} ${escapeHtml(item.unit)}`).join(', ')}.`;
  target.innerHTML = `<strong>${money(plan.monthly_amount)} each month for ${plan.duration_months} months</strong><span>${benefit}</span>`;
}
function renderPlans() {
  $('#plans-list').innerHTML = plans.length ? plans.map(plan => {
    const benefit = plan.plan_type === 'cash'
      ? `Payout ${money(Number(plan.monthly_amount) * Number(plan.duration_months) + Number(plan.cash_bonus))}, including ${money(plan.cash_bonus)} return`
      : plan.items.map(item => `${escapeHtml(item.name)} (${escapeHtml(item.quantity)} ${escapeHtml(item.unit)})`).join(', ');
    return `<article class="plan-row"><div class="plan-copy"><div class="plan-row-heading"><strong>${escapeHtml(plan.name)}</strong><span class="pill">${plan.plan_type === 'cash' ? 'Cash' : 'Products'}</span>${Number(plan.is_demo) ? '<span class="demo-label">Sample</span>' : ''}</div><p>${money(plan.monthly_amount)} monthly · ${plan.duration_months} months</p><small>${benefit}</small></div><div class="plan-actions"><button class="button secondary" type="button" data-edit-plan="${plan.id}">Edit</button><button class="button secondary" type="button" data-delete-plan="${plan.id}">Delete</button></div></article>`;
  }).join('') : '<p class="muted">Create a plan before onboarding members.</p>';
  renderPlanOptions();
}
async function loadPlans() {
  plans = await api('/api/admin/plans');
  renderPlans();
}
function togglePlanFields() {
  const isCash = $('#plan-type').value === 'cash';
  $('#cash-fields').hidden = !isCash;
  $('#product-fields').hidden = isCash;
  for (const input of $('#product-item-list').querySelectorAll('input')) input.required = !isCash;
}
function updateProductItemControls() {
  const rows = [...$('#product-item-list').children];
  $('#add-product-item').disabled = rows.length >= 25;
  for (const [index, row] of rows.entries()) {
    const removeButton = row.querySelector('[data-remove-product-item]');
    removeButton.disabled = rows.length === 1;
    removeButton.setAttribute('aria-label', `Remove product item ${index + 1}`);
  }
}
function addProductItem(item = {}) {
  const list = $('#product-item-list');
  if (list.children.length >= 25) return null;
  const row = document.createElement('div');
  row.className = 'product-item-row';
  row.innerHTML = `
    <label>Item name<input data-item-name maxlength="80" autocomplete="off" required placeholder="e.g. Rice"></label>
    <label>Quantity<input data-item-quantity type="text" inputmode="decimal" maxlength="16" pattern="[0-9]+([.][0-9]{1,3})?" autocomplete="off" required placeholder="1"></label>
    <label>Unit<input data-item-unit maxlength="24" autocomplete="off" required placeholder="kg"></label>
    <button class="icon-button product-item-remove" type="button" data-remove-product-item title="Remove item" aria-label="Remove item">&times;</button>
  `;
  row.querySelector('[data-item-name]').value = item.name || '';
  row.querySelector('[data-item-quantity]').value = item.quantity ?? '';
  row.querySelector('[data-item-unit]').value = item.unit || '';
  list.append(row);
  updateProductItemControls();
  return row;
}
function renderProductItems(items = []) {
  $('#product-item-list').replaceChildren();
  if (items.length) {
    for (const item of items) addProductItem(item);
  } else addProductItem();
  updateProductItemControls();
}
function readProductItems() {
  const rows = [...$('#product-item-list').querySelectorAll('.product-item-row')];
  if (!rows.length) throw new Error('Add at least one product item.');
  return rows.map((row, index) => {
    const name = row.querySelector('[data-item-name]').value.trim();
    const quantity = row.querySelector('[data-item-quantity]').value.trim();
    const unit = row.querySelector('[data-item-unit]').value.trim();
    if (!name || name.length > 80) {
      throw new Error(`Product item ${index + 1}: enter a name of at most 80 characters.`);
    }
    if (quantity.length > 16 || !/^\d+(\.\d{1,3})?$/.test(quantity) || !Number.isFinite(Number(quantity)) || Number(quantity) <= 0) {
      throw new Error(`Product item ${index + 1}: quantity must be greater than zero with up to 3 decimal places.`);
    }
    if (!unit || unit.length > 24) {
      throw new Error(`Product item ${index + 1}: enter a unit of at most 24 characters.`);
    }
    return { name, quantity, unit };
  });
}
function editPlan(plan) {
  const form = $('#plan-form');
  form.elements.plan_id.value = plan.id;
  form.elements.name.value = plan.name;
  form.elements.plan_type.value = plan.plan_type;
  form.elements.monthly_amount.value = plan.monthly_amount;
  form.elements.duration_months.value = plan.duration_months;
  form.elements.cash_bonus.value = plan.cash_bonus;
renderProductItems(plan.items);
  $('#plan-dialog-title').textContent = 'Edit plan';
  togglePlanFields();
  $('#plan-dialog').showModal();
}
const planTypeName = type => type === 'cash' ? 'Cash return' : type === 'product' ? 'Product bundle' : 'Legacy';
function paymentSummary(chit) {
  const installments = chit.installments || [];
  if (!installments.length) {
    return `<section class="payment-summary" data-payment-summary><strong>Payment breakdown unavailable</strong><small>This older plan has no recorded monthly payment schedule.</small></section>`;
  }

  const paid = installments.reduce((sum, item) =>
    sum + (item.payment_status === 'paid' ? Number(item.amount) : 0), 0);
  const remaining = installments.reduce((sum, item) =>
    sum + (item.payment_status === 'pending' ? Number(item.amount) : 0), 0);
  const total = installments.reduce((sum, item) => sum + Number(item.amount), 0);
  const paidCount = installments.filter(item => item.payment_status === 'paid').length;
  const progress = Math.round((paidCount / installments.length) * 100);

  return `<section class="payment-summary" data-payment-summary aria-label="Payment breakdown">
    <div class="payment-summary-grid">
      <div><span>Paid so far</span><strong>${money(paid)}</strong></div>
      <div><span>Still to pay</span><strong>${money(remaining)}</strong></div>
      <div><span>Total scheduled</span><strong>${money(total)}</strong></div>
    </div>
    <div class="payment-progress" role="progressbar" aria-label="Monthly payments paid" aria-valuemin="0" aria-valuemax="${installments.length}" aria-valuenow="${paidCount}">
      <span style="width:${progress}%"></span>
    </div>
    <small>${paidCount} of ${installments.length} monthly payments paid (${progress}%).</small>
  </section>`;
}
function memberPaymentOverview(chits) {
  if (!chits.length) return '';
  const installments = chits.flatMap(chit => chit.installments || []);
  const paid = installments.reduce((sum, item) =>
    sum + (item.payment_status === 'paid' ? Number(item.amount) : 0), 0);
  const remaining = installments.reduce((sum, item) =>
    sum + (item.payment_status === 'pending' ? Number(item.amount) : 0), 0);
  const total = installments.reduce((sum, item) => sum + Number(item.amount), 0);
  const paidCount = installments.filter(item => item.payment_status === 'paid').length;
  const unscheduled = chits.filter(chit => !chit.installments?.length).length;
  const note = installments.length
    ? `Across ${chits.length} chit${chits.length === 1 ? '' : 's'}${unscheduled ? `; ${unscheduled} older chit${unscheduled === 1 ? ' has' : 's have'} no payment schedule and are excluded` : ''}.`
    : 'No monthly payment schedules are recorded for this member.';

  return `<section id="member-payment-overview" class="member-payment-overview" aria-label="Member payment overview">
    <h3>Payment overview</h3>
    ${installments.length ? `<div class="member-payment-stats">
      <div><span>Collected so far</span><strong>${money(paid)}</strong></div>
      <div><span>Still due</span><strong>${money(remaining)}</strong></div>
      <div><span>Total scheduled</span><strong>${money(total)}</strong></div>
      <div><span>Monthly payments paid</span><strong>${paidCount} / ${installments.length}</strong></div>
    </div>` : ''}
    <small>${note}</small>
  </section>`;
}
function card(chit, editable) {
  const installments = chit.installments || [];
  const items = chit.items || [];
  const paidCount = installments.filter(item => item.payment_status === 'paid').length;
  const isCash = chit.plan_type === 'cash';
  const canSettle = chit.lifecycle === 'completed' || !installments.length || paidCount === installments.length;
  const statusLabel = installments.length
    ? `${paidCount}/${installments.length} months paid`
    : chit.plan_type === 'legacy' ? (chit.payment_status === 'paid' ? 'Paid' : 'Pending') : 'No payment schedule';
  const maturity = isCash
    ? `<div class="maturity-summary"><span>Cash payout at month ${chit.duration_months}</span><strong>${money(chit.total_amount)}</strong><small>${money(Number(chit.monthly_amount) * Number(chit.duration_months))} contributions + ${money(chit.cash_bonus)} return</small></div>`
    : chit.plan_type === 'product'
      ? `<div class="maturity-summary"><span>Products at month ${chit.duration_months}</span><ul class="product-list">${items.map(item => `<li>${escapeHtml(item.name)} · ${escapeHtml(item.quantity)} ${escapeHtml(item.unit)}</li>`).join('')}</ul></div>`
      : `<div class="maturity-summary"><span>Total chit value</span><strong>${money(chit.total_amount)}</strong></div>`;
  const paymentList = installments.length
    ? `<details class="installment-list" open><summary data-installment-summary>Monthly payments · ${paidCount}/${installments.length} paid</summary><div class="installment-rows">${installments.map(item => `<div class="installment-row" data-installment-row="${item.id}"><div><strong>Month ${item.installment_no}</strong><small>${prettyDate(item.due_date)} · ${money(item.amount)}</small></div><span class="status ${item.payment_status}">${item.payment_status === 'paid' ? 'Paid' : 'Due'}</span>${editable ? `<button class="button secondary" type="button" data-installment="${item.id}" data-next-status="${item.payment_status === 'paid' ? 'pending' : 'paid'}">Mark ${item.payment_status === 'paid' ? 'due' : 'paid'}</button>` : ''}</div>`).join('')}</div></details>`
    : '';
  return `<article class="chit-card ${chit.lifecycle === 'completed' ? 'completed' : ''}" data-chit-card="${chit.id}">
    <div class="card-heading"><h3>${escapeHtml(chit.name)}</h3><span class="status ${chit.payment_status}" data-chit-status>${statusLabel}</span></div>
    <div class="amount">${money(chit.monthly_amount)}</div><div class="amount-caption">MONTHLY CONTRIBUTION</div>
    <dl class="card-data"><div><dt>Plan type</dt><dd>${isCash ? 'Cash return' : chit.plan_type === 'product' ? 'Product bundle' : 'Legacy'}</dd></div><div><dt>Duration</dt><dd>${chit.duration_months} months</dd></div><div><dt>First payment</dt><dd>${prettyDate(chit.start_date)}</dd></div><div><dt>${chit.lifecycle === 'completed' ? 'Last due date' : 'Next payment'}</dt><dd data-chit-due-date>${prettyDate(chit.due_date)}</dd></div></dl>
    ${maturity}${paymentSummary(chit)}${paymentList}
    ${editable ? `<div class="card-controls"><button class="button secondary" data-lifecycle="${chit.id}" ${canSettle ? '' : 'disabled title="Mark all monthly payments paid before settlement."'}>${chit.lifecycle === 'active' ? 'Mark settled' : 'Restore to active'}</button></div>` : ''}
  </article>`;
}
function updatePaymentCard(chit, installment) {
  const cardElement = document.querySelector(`[data-chit-card="${chit.id}"]`);
  if (!cardElement) return;
  const paidCount = chit.installments.filter(item => item.payment_status === 'paid').length;
  const statusLabel = `${paidCount}/${chit.installments.length} months paid`;
  const headerStatus = cardElement.querySelector('[data-chit-status]');
  headerStatus.className = `status ${chit.payment_status}`;
  headerStatus.textContent = statusLabel;
  cardElement.querySelector('[data-payment-summary]').outerHTML = paymentSummary(chit);
  const dueDate = chit.installments.find(item => item.payment_status === 'pending')?.due_date ||
    installment.due_date;
  cardElement.querySelector('[data-chit-due-date]').textContent = prettyDate(dueDate);
  const row = cardElement.querySelector(`[data-installment-row="${installment.id}"]`);
  if (!row) return;
  const rowStatus = row.querySelector('.status');
  rowStatus.className = `status ${installment.payment_status}`;
  rowStatus.textContent = installment.payment_status === 'paid' ? 'Paid' : 'Due';
  const button = row.querySelector('[data-installment]');
  button.dataset.nextStatus = installment.payment_status === 'paid' ? 'pending' : 'paid';
  button.textContent = installment.payment_status === 'paid' ? 'Mark due' : 'Mark paid';
  const summary = cardElement.querySelector('[data-installment-summary]');
  summary.textContent = `Monthly payments · ${statusLabel}`;
  const settleButton = cardElement.querySelector('[data-lifecycle]');
  if (settleButton && chit.lifecycle === 'active') {
    const canSettle = paidCount === chit.installments.length;
    settleButton.disabled = !canSettle;
    if (canSettle) settleButton.removeAttribute('title');
    else settleButton.title = 'Mark all monthly payments paid before settlement.';
  }
}
function renderChitCard(chit, editable) {
  return chit
    ? `<div class="chit-grid">${card(chit, editable)}</div>`
    : '<div class="panel empty-small">No chit plans yet. Use Add chit to assign one.</div>';
}
function chitOptions(chits, selectedId) {
  return chits.map(chit => `<option value="${chit.id}" ${chit.id === selectedId ? 'selected' : ''}>${escapeHtml(planTypeName(chit.plan_type))} · ${escapeHtml(chit.name)} · ${money(chit.monthly_amount)}/month${chit.lifecycle === 'completed' ? ' · Completed' : ''}</option>`).join('');
}
function renderPublicChits(chits, chitId = null) {
  publicChits = chits;
  const selected = chits.find(chit => chit.id === chitId) || chits[0];
  selectedPublicChitId = selected?.id ?? null;
  $('#public-tabs').innerHTML = chits.map((chit, index) => {
    const isSelected = chit.id === selectedPublicChitId;
    return `<button class="chit-tab ${isSelected ? 'selected' : ''}" type="button" data-public-chit="${chit.id}" aria-pressed="${isSelected}">
      <span class="chit-tab-index">Chit ${index + 1}</span><strong>${escapeHtml(chit.name)}</strong>
      <small>${escapeHtml(planTypeName(chit.plan_type))} · ${money(chit.monthly_amount)} monthly · ${chit.lifecycle === 'active' ? 'Active' : 'Completed'}</small>
    </button>`;
  }).join('');
  $('#public-chits').innerHTML = selected
    ? `<div class="public-chit-panel"><div class="chit-grid">${card(selected, false)}</div></div>`
    : '<div class="panel empty-small">No chit records yet.</div>';
}
async function selectMember(userId, chitId = null) {
  const version = ++detailVersion;
  selectedId = userId;
  selectedChitId = chitId;
$('.workspace-grid').classList.add('member-selected');
  renderMembers();
$('#member-detail').innerHTML = '<button class="mobile-back" id="back-to-members" type="button">&larr; Back to members</button><div class="panel empty-state">Loading member records...</div>';
  try {
    const chits = await api(`/api/admin/users/${userId}/chits`);
    if (version !== detailVersion || !token) return;
    selectedChits = chits;
    if (!chits.some(chit => chit.id === selectedChitId)) selectedChitId = chits[0]?.id ?? null;
    const user = users.find(item => item.id === userId);
    if (!user) throw new Error('Member no longer exists. Reload the page.');
    renderMembers();
    $('#member-detail').innerHTML = `<button class="mobile-back" id="back-to-members" type="button">&larr; Back to members</button><div class="panel"><div class="detail-top"><span class="avatar">${escapeHtml(initials(user.name))}</span><div><h2>${escapeHtml(user.name)}</h2><p class="muted">+${escapeHtml(user.phone)}</p></div></div>
      <div class="member-actions"><button class="button primary" id="add-chit">+ Add chit</button><button class="button secondary" id="copy-link">Copy private link</button><a class="button secondary" href="${escapeHtml(user.link)}" target="_blank" rel="noopener noreferrer">View page &nearr;</a><button class="button secondary" id="notify-member">Send WhatsApp</button></div></div>
      ${memberPaymentOverview(chits)}
      ${chits.length ? `<label class="chit-picker">View chit plan<select id="member-chit-select">${chitOptions(chits, selectedChitId)}</select></label>` : ''}
      <div id="member-chit-view">${renderChitCard(chits.find(chit => chit.id === selectedChitId), true)}</div>`;
  } catch (error) {
    if (version !== detailVersion) return;
    $('#member-detail').innerHTML = '<button class="mobile-back" id="back-to-members" type="button">&larr; Back to members</button><div class="panel empty-state"><p>Could not load this member.</p><button class="button secondary" id="retry-detail">Retry</button></div>';
    throw error;
  }
}
$('#search').addEventListener('input', renderMembers);
$('#logout').addEventListener('click', () => { clearNotice(); clearSession(); });
$('#user-plan').addEventListener('change', () => renderPlanPreview($('#user-plan').value, '#user-plan-preview'));
$('#chit-plan').addEventListener('change', () => renderPlanPreview($('#chit-plan').value, '#chit-plan-preview'));
$('#plan-type').addEventListener('change', togglePlanFields);
$('#new-plan').addEventListener('click', () => {
  const form = $('#plan-form');
  form.reset();
  form.elements.plan_id.value = '';
  renderProductItems();
  $('#plan-dialog-title').textContent = 'Create plan';
  togglePlanFields();
  $('#plan-dialog').showModal();
});
$('#add-product-item').addEventListener('click', () => {
  const row = addProductItem();
  row?.querySelector('[data-item-name]').focus();
});
$('#product-item-list').addEventListener('click', event => {
  const button = event.target.closest('[data-remove-product-item]');
  if (!button || button.disabled) return;
  button.closest('.product-item-row').remove();
  updateProductItemControls();
});
$('#plans-list').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.editPlan) {
    const plan = plans.find(item => item.id === Number(button.dataset.editPlan));
    if (plan) editPlan(plan);
    return;
  }
  if (button.dataset.deletePlan) void busy(button, async () => {
    const plan = plans.find(item => item.id === Number(button.dataset.deletePlan));
    if (!plan || !confirm(`Delete the "${plan.name}" plan? Assigned member plans are kept safe and cannot be deleted.`)) return;
    await api(`/api/admin/plans/${plan.id}`, { method: 'DELETE' });
    plans = plans.filter(item => item.id !== plan.id);
    renderPlans();
    notice('Plan deleted.');
  });
});
$('#plan-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  void busy(form.querySelector('button[type="submit"]'), async () => {
    const data = Object.fromEntries(new FormData(form));
    const planId = data.plan_id;
    delete data.plan_id;
  data.items = data.plan_type === 'product' ? readProductItems() : [];
    const saved = await api(planId ? `/api/admin/plans/${planId}` : '/api/admin/plans', {
      method: planId ? 'PUT' : 'POST',
      body: JSON.stringify(data)
    });
    plans = planId ? plans.map(plan => plan.id === saved.id ? saved : plan) : [...plans, saved];
    renderPlans();
    form.reset();
    renderProductItems();
    togglePlanFields();
    $('#plan-dialog').close();
    notice(planId ? 'Plan updated.' : 'Plan created.');
  });
});
$('#login-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  void busy(form.querySelector('button'), async () => {
    const result = await api('/api/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    token = result.token;
    try { localStorage.setItem('chitpandu.admin', JSON.stringify(result)); }
    catch { notice('Signed in, but browser storage is blocked. Login will not persist after reload.', true); }
    form.reset();
    await Promise.all([loadUsers(), loadPlans()]);
    showView('admin-view');
  });
});
function openUserDialog() {
  clearNotice();
  $('#user-start-date').value = todayISO();
  $('#user-dialog').showModal();
}
$('#new-user').addEventListener('click', openUserDialog);
for (const button of document.querySelectorAll('.close-dialog')) button.addEventListener('click', () => button.closest('dialog').close());
$('#user-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  void busy(form.querySelector('button'), async () => {
    const data = Object.fromEntries(new FormData(form));
    const phone = String(data.phone).replace(/^\+/, '');
    let existing = users.find(user => user.phone === phone);
    if (!existing) {
      try {
        const user = await api('/api/admin/users', { method: 'POST', body: JSON.stringify(data) });
        users.unshift(user);
        $('#search').value = '';
        renderMembers();
        form.reset();
        $('#user-dialog').close();
        notice('Member created. Their private link is ready to share.');
        await selectMember(user.id, user.chits?.[0]?.id ?? null);
        return;
      } catch (error) {
        if (error.status !== 409) throw error;
        await loadUsers();
        existing = users.find(user => user.phone === phone);
        if (!existing) throw error;
      }
    }
    const chitCount = existing.chits?.length || 0;
    const plan = plans.find(item => String(item.id) === String(data.plan_id));
    const prompt = chitCount
      ? `${existing.name} already has ${chitCount} chit${chitCount === 1 ? '' : 's'}. Add "${plan?.name || 'this plan'}" as another chit?`
      : `${existing.name} already exists. Add "${plan?.name || 'this plan'}" to this member?`;
    if (!confirm(prompt)) return;
    const chit = await api(`/api/admin/users/${existing.id}/chits`, {
      method: 'POST',
      body: JSON.stringify({ plan_id: data.plan_id, start_date: data.start_date })
    });
    existing.chits = [chit, ...(existing.chits || []).filter(item => item.id !== chit.id)];
    $('#search').value = '';
    renderMembers();
    form.reset();
    $('#user-dialog').close();
    notice(`Another chit was added to ${existing.name}.`);
    await selectMember(existing.id, chit.id);
  });
});
$('#members-list').addEventListener('click', event => {
  if (event.target.closest('[data-add-member]')) {
    openUserDialog();
    return;
  }
  const button = event.target.closest('[data-member]');
  if (button) void busy(button, () => selectMember(Number(button.dataset.member)));
});
$('#chit-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const userId = selectedId;
  void busy(form.querySelector('button'), async () => {
    const chit = await api(`/api/admin/users/${userId}/chits`, { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    const user = users.find(item => item.id === userId);
    if (user) user.chits = [chit, ...(user.chits || []).filter(item => item.id !== chit.id)];
    form.reset();
    $('#chit-dialog').close();
    notice('Chit saved.');
    if (selectedId === userId) await selectMember(userId, chit.id);
  });
});
$('#member-detail').addEventListener('change', event => {
  if (event.target.id !== 'member-chit-select') return;
  selectedChitId = Number(event.target.value);
  renderMembers();
  $('#member-chit-view').innerHTML = renderChitCard(
    selectedChits.find(chit => chit.id === selectedChitId),
    true
  );
});
$('#public-tabs').addEventListener('click', event => {
  const button = event.target.closest('[data-public-chit]');
  if (button) renderPublicChits(publicChits, Number(button.dataset.publicChit));
});
$('#member-detail').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.id === 'back-to-members') {
    selectedId = null;
        selectedChitId = null;
    selectedChits = [];
    detailVersion++;
    $('.workspace-grid').classList.remove('member-selected');
    $('#member-detail').innerHTML = emptyDetail;
    renderMembers();
    return;
  }
  const userId = selectedId;
  const user = users.find(item => item.id === userId);
  if (!user) return;
  if (button.id === 'add-chit') {
    clearNotice();
    $('#chit-start-date').value = todayISO();
    $('#chit-dialog').showModal();
    return;
  }
  void busy(button, async () => {
    if (button.id === 'retry-detail') { await selectMember(userId, selectedChitId); return; }
    if (button.id === 'copy-link') {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable. Open "View page" and copy its full URL.');
      await navigator.clipboard.writeText(user.link);
      notice('Private link copied. Share it only with this member.');
    } else if (button.id === 'notify-member') {
      if (!confirm(`Send a WhatsApp notification to ${user.name} (+${user.phone})? Send only if they have opted in.`)) return;
      const result = await api(`/api/admin/users/${userId}/notify`, { method: 'POST', body: '{}' });
      notice(result.message);
    } else if (button.dataset.installment) {
      const installmentId = Number(button.dataset.installment);
      const chit = selectedChits.find(item => item.installments.some(payment => payment.id === installmentId));
      const installment = chit?.installments.find(payment => payment.id === installmentId);
      if (!chit || !installment) throw new Error('Could not find the chit for this monthly payment. Reload the member and try again.');
      const nextStatus = button.dataset.nextStatus;
      const action = nextStatus === 'paid' ? 'paid' : 'due';
      if (!confirm(`Are you sure you want to mark Month ${installment.installment_no} as ${action}?`)) return;
      const updatedInstallment = await api(`/api/admin/installments/${button.dataset.installment}`, {
        method: 'PATCH',
       body: JSON.stringify({ payment_status: nextStatus })
      });
      Object.assign(installment, updatedInstallment);
      const paidCount = chit.installments.filter(item => item.payment_status === 'paid').length;
      chit.payment_status = paidCount === chit.installments.length ? 'paid' : 'pending';
      chit.due_date = chit.installments.find(item => item.payment_status === 'pending')?.due_date || updatedInstallment.due_date;
      updatePaymentCard(chit, installment);
      $('#member-payment-overview').outerHTML = memberPaymentOverview(selectedChits);
      showSnackbar(`Month ${installment.installment_no} marked ${action}.`);
    } else if (button.dataset.lifecycle) {
      const chit = selectedChits.find(item => item.id === Number(button.dataset.payment || button.dataset.lifecycle));
      if (!chit) return;
      if (button.dataset.lifecycle && !confirm(chit.lifecycle === 'active' ? 'Move this chit to older records?' : 'Restore this chit to active records?')) return;
      const lifecycle = chit.lifecycle === 'active' ? 'completed' : 'active';
      await api(`/api/admin/chits/${chit.id}`, { method: 'PATCH', body: JSON.stringify({ lifecycle }) });
      const summary = user.chits?.find(item => item.id === chit.id);
      if (summary) summary.lifecycle = lifecycle;
      showSnackbar(lifecycle === 'completed' ? 'Chit moved to older records.' : 'Chit restored to active records.');
      if (selectedId === userId) await selectMember(userId, Number(button.dataset.lifecycle));
    }
  });
});
async function initialize() {
  showView('loading');
  if (location.protocol === 'file:') {
  $('#page-error').textContent = 'The frontend was opened as a local file, so the browser cannot reach the backend API.';
  $('#error-view .muted').textContent = 'Serve frontend/ over HTTP (for example, with VS Code Live Server) and set CHITPANDU_API_BASE_URL in config.js to the backend origin.';
    showView('error-view');
    return;
  }
  isAdmin = location.pathname === '/admin' || location.pathname === '/';
  if (isAdmin) {
    try {
      const saved = JSON.parse(localStorage.getItem('chitpandu.admin') || 'null');
      if (saved && typeof saved.token === 'string' && saved.expiresAt > Date.now()) token = saved.token;
      else localStorage.removeItem('chitpandu.admin');
    } catch { notice('Saved login could not be read. Please sign in; browser storage may be disabled.', true); }
    if (!token) { showView('login-view'); return; }
    try { await Promise.all([loadUsers(), loadPlans()]); showView('admin-view'); }
    catch (error) {
      if (!token) { notice(error.message, true); return; }
      $('#page-error').textContent = error.message;
      showView('error-view');
    }
    return;
  }
  token = '';
  try {
    const key = new URLSearchParams(location.search).get('key') || '';
    const data = await api(`/api/member/${encodeURIComponent(location.pathname.slice(1))}?key=${encodeURIComponent(key)}`);
    $('#public-name').textContent = `Hello, ${data.name}.`;
    const active = data.chits.filter(chit => chit.lifecycle === 'active');
    $('#public-summary').innerHTML = `<div class="stat"><span>Active chits</span><strong>${active.length}</strong><small>Your ongoing contributions</small></div><div class="stat"><span>Monthly contribution</span><strong class="stat-word">${money(active.reduce((sum, chit) => sum + Number(chit.monthly_amount), 0))}</strong><small>Across all active chits</small></div><div class="stat"><span>Completed chits</span><strong>${data.chits.length - active.length}</strong><small>Your past chit journey</small></div>`;
    renderPublicChits(data.chits);
    showView('public-view');
  } catch (error) {
    $('#page-error').textContent = error.message;
    showView('error-view');
  }
}
$('#retry-page').addEventListener('click', () => { clearNotice(); void initialize(); });
void initialize();
