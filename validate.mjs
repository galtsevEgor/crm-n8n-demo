import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = dirname(fileURLToPath(import.meta.url));

const REQUIRED_FILES = [
  'compose.yaml',
  'server.mjs',
  'check.mjs',
  'test-reliability.mjs',
  'workflow.json',
  'README.md',
  'public/index.html',
  'public/app.js',
  'public/style.css',
];

for (const relPath of REQUIRED_FILES) {
  const fullPath = join(ROOT_DIR, relPath);
  assert.ok(existsSync(fullPath), `Missing required project file: ${relPath}`);
}

const workflowRaw = readFileSync(join(ROOT_DIR, 'workflow.json'), 'utf8');
const serverRaw = readFileSync(join(ROOT_DIR, 'server.mjs'), 'utf8');
const composeRaw = readFileSync(join(ROOT_DIR, 'compose.yaml'), 'utf8');

// Hygiene checks: synthetic data only, no live Telegram tokens or external endpoints.
const LIVE_TOKEN_PATTERN = /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/;
for (const [label, content] of [['workflow.json', workflowRaw], ['server.mjs', serverRaw]]) {
  assert.ok(!LIVE_TOKEN_PATTERN.test(content), `${label} must not contain live bot tokens`);
  assert.ok(!content.includes('api.telegram.org'), `${label} must not call live api.telegram.org`);
}

// Docker isolation checks.
assert.ok(/internal:\s*true/.test(composeRaw), 'compose.yaml must keep internal: true on demo network');
assert.ok(composeRaw.includes('127.0.0.1:8791:8791'), 'compose.yaml must bind UI port to 127.0.0.1 only');

const workflow = JSON.parse(workflowRaw);
assert.equal(workflow.id, 'EgorCrmDemoFlow1', 'Unexpected workflow id');
assert.ok(Array.isArray(workflow.nodes), 'workflow.nodes must be an array');
assert.equal(workflow.nodes.length, 14, `Expected 14 n8n nodes, got ${workflow.nodes.length}`);

const nodesByName = new Map();
const nodeIds = new Set();
for (const node of workflow.nodes) {
  assert.ok(typeof node.name === 'string' && node.name.length > 0, 'Every node must have a non-empty name');
  assert.ok(typeof node.id === 'string' && node.id.length > 0, `Node ${node.name} must have a non-empty id`);
  assert.ok(!nodesByName.has(node.name), `Duplicate node name: ${node.name}`);
  assert.ok(!nodeIds.has(node.id), `Duplicate node id: ${node.id}`);
  nodesByName.set(node.name, node);
  nodeIds.add(node.id);
}

const webhookNodes = workflow.nodes.filter((node) => node.type === 'n8n-nodes-base.webhook');
assert.equal(webhookNodes.length, 1, 'Workflow must include exactly one webhook trigger node');
assert.equal(webhookNodes[0].parameters?.path, 'crm-demo', 'Webhook path must remain crm-demo');
assert.equal(webhookNodes[0].parameters?.responseMode, 'lastNode', 'Webhook responseMode must be lastNode');

const expectedHttpUrls = new Map([
  ['Найти или создать контакт', 'http://app:8792/contacts'],
  ['Создать сделку по ID заявки', 'http://app:8792/deals'],
  ['Уведомить в Telegram', 'http://app:8792/telegram'],
]);
for (const [name, expectedUrl] of expectedHttpUrls) {
  const node = nodesByName.get(name);
  assert.ok(node, `Missing HTTP node: ${name}`);
  assert.equal(node.type, 'n8n-nodes-base.httpRequest', `Node ${name} must be httpRequest`);
  assert.equal(node.parameters?.url, expectedUrl, `Unexpected URL in ${name}`);
  assert.equal(node.parameters?.options?.response?.response?.neverError, true, `${name} must set neverError: true`);
}
assert.ok(
  String(nodesByName.get('Уведомить в Telegram').parameters?.jsonBody || '').includes('idempotencyKey'),
  'Telegram HTTP node must forward idempotencyKey',
);

assert.ok(
  workflow.connections && typeof workflow.connections === 'object' && !Array.isArray(workflow.connections),
  'workflow.connections must be an object',
);
const connectionSources = Object.keys(workflow.connections);
assert.ok(connectionSources.length > 0, 'workflow.connections must not be empty');

for (const sourceName of connectionSources) {
  assert.ok(nodesByName.has(sourceName), `Connection source references unknown node: ${sourceName}`);
  const outputsByType = workflow.connections[sourceName];
  assert.ok(outputsByType && typeof outputsByType === 'object', `Invalid connection map for ${sourceName}`);
  for (const branchList of Object.values(outputsByType)) {
    assert.ok(Array.isArray(branchList), `Expected branch array for ${sourceName}`);
    for (const branch of branchList) {
      assert.ok(Array.isArray(branch), `Expected target edge array for ${sourceName}`);
      for (const edge of branch) {
        assert.ok(
          edge && typeof edge.node === 'string' && nodesByName.has(edge.node),
          `Connection target from ${sourceName} references unknown node: ${edge?.node}`,
        );
      }
    }
  }
}

// Every IF node must connect both TRUE and FALSE branches explicitly.
for (const node of workflow.nodes) {
  if (node.type === 'n8n-nodes-base.if') {
    const branches = workflow.connections[node.name]?.main;
    assert.ok(Array.isArray(branches) && branches.length === 2, `IF node "${node.name}" must define 2 branches`);
    assert.ok(branches[0]?.length > 0, `IF node "${node.name}" missing TRUE branch target`);
    assert.ok(branches[1]?.length > 0, `IF node "${node.name}" missing FALSE branch target`);
  }
}

// Verify independent Telegram retry path bypasses CRM directly into Telegram node.
const telegramRoute = workflow.connections['Только алерт Telegram?']?.main;
assert.equal(telegramRoute?.[0]?.[0]?.node, 'Уведомить в Telegram', 'Telegram-only mode must route directly to Telegram node');
assert.equal(telegramRoute?.[1]?.[0]?.node, 'Найти или создать контакт', 'Full mode must route to CRM contact node');

const alertCheck = workflow.connections['Алерт доставлен?']?.main;
assert.equal(alertCheck?.[0]?.[0]?.node, 'Алерт подтверждён', 'Delivered alert must route to confirmation node');
assert.equal(alertCheck?.[1]?.[0]?.node, 'Алерт в очередь', 'Failed alert must route to alert queue node');

console.log(`Static validation passed: ${REQUIRED_FILES.length} files, ${workflow.nodes.length} nodes, independent Telegram retry & hygiene verified.`);
