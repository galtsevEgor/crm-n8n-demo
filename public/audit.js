'use strict';

// Reconcile the records themselves. A delivery flag can be stale after a lost response.
function auditDelivery({ submissions, deals, notifications }) {
  const groups = new Map();
  const dealsById = new Map();
  function group(id) {
    if (!groups.has(id)) groups.set(id, {id, leads: [], deals: [], alerts: [], mismatch: false});
    return groups.get(id);
  }
  for (const lead of submissions) group(lead.id).leads.push(lead);
  for (const deal of deals) {
    const owner = group(deal.submissionId);
    owner.deals.push(deal);
    const previous = dealsById.get(deal.id);
    if (previous) previous.mismatch = owner.mismatch = true;
    dealsById.set(deal.id, owner);
  }
  for (const alert of notifications) {
    const owner = group(alert.submissionId);
    owner.alerts.push(alert);
    const linked = dealsById.get(alert.dealId);
    if (linked !== owner || owner.deals[0]?.contactId !== alert.contactId) {
      owner.mismatch = true;
      if (linked) linked.mismatch = true;
    }
  }

  const sources = new Map();
  const records = [];
  for (const {id, leads, deals, alerts, mismatch} of groups.values()) {
    const lead = leads[0];
    let status = 'delivered';
    if (!lead) status = 'orphan';
    else if (leads.length > 1 || deals.length > 1 || alerts.length > 1) status = 'duplicate';
    else if (mismatch) status = 'mismatch';
    else if (!deals.length) status = 'missing_deal';
    else if (!alerts.length) status = 'missing_alert';
    const inFlight = lead?.status === 'processing' || lead?.alertStatus === 'processing';
    const retry = inFlight ? null : status === 'missing_alert' ? 'retry-alert' : status === 'missing_deal' ? 'replay' : null;
    const channel = lead?.channel || '';
    const source = lead?.source || '';
    if (lead) {
      const key = JSON.stringify([channel, source]);
      if (!sources.has(key)) sources.set(key, {channel, source, received: 0, saved: 0, delivered: 0});
      const counts = sources.get(key);
      counts.received++;
      if (deals.length === 1) counts.saved++;
      if (status === 'delivered') counts.delivered++;
    }
    records.push({id, channel, source, deals: deals.length, alerts: alerts.length, status, retry});
  }
  return {sources: [...sources.values()], records, exceptions: records.filter(r => r.status !== 'delivered')};
}

function deliveryCsv(report) {
  function field(value) {
    const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ');
    const safe = /^\s*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  const columns = ['id', 'channel', 'source', 'deals', 'alerts', 'status'];
  const rows = report.records.map(r => columns.map(c => field(r[c])).join(';'));
  return '\uFEFF' + [columns.join(';'), ...rows].join('\r\n') + '\r\n';
}

if (typeof module !== 'undefined') module.exports = {auditDelivery, deliveryCsv};
