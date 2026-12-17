import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = dirname(fileURLToPath(import.meta.url));

const REQUIRED_FILES = [
  'compose.yaml',
  'server.mjs',
  'check.mjs',
  'workflow.json',
  'public/index.html',
  'public/app.js',
  'public/style.css',
];

for (const relPath of REQUIRED_FILES) {
  const fullPath = join(ROOT_DIR, relPath);
  assert.ok(existsSync(fullPath), `Missing required project file: ${relPath}`);
}

const workflow = JSON.parse(readFileSync(join(ROOT_DIR, 'workflow.json'), 'utf8'));
assert.equal(workflow.id, 'EgorCrmDemoFlow1', 'Unexpected workflow id');
assert.ok(Array.isArray(workflow.nodes), 'workflow.nodes must be an array');
assert.equal(workflow.nodes.length, 9, `Expected 9 n8n nodes, got ${workflow.nodes.length}`);

const nodeNames = new Set();
for (const node of workflow.nodes) {
  assert.ok(typeof node.name === 'string' && node.name.length > 0, 'Every node must have a non-empty name');
  assert.ok(!nodeNames.has(node.name), `Duplicate node name: ${node.name}`);
  nodeNames.add(node.name);
}

const webhookNodes = workflow.nodes.filter((node) => node.type === 'n8n-nodes-base.webhook');
assert.ok(webhookNodes.length >= 1, 'Workflow must include at least one n8n webhook trigger node');

assert.ok(
  workflow.connections && typeof workflow.connections === 'object' && !Array.isArray(workflow.connections),
  'workflow.connections must be an object',
);
const connectionSources = Object.keys(workflow.connections);
assert.ok(connectionSources.length > 0, 'workflow.connections must not be empty');

for (const sourceName of connectionSources) {
  assert.ok(nodeNames.has(sourceName), `Connection source references unknown node: ${sourceName}`);
  const outputsByType = workflow.connections[sourceName];
  assert.ok(outputsByType && typeof outputsByType === 'object', `Invalid connection map for ${sourceName}`);
  for (const branchList of Object.values(outputsByType)) {
    assert.ok(Array.isArray(branchList), `Expected branch array for ${sourceName}`);
    for (const branch of branchList) {
      assert.ok(Array.isArray(branch), `Expected target edge array for ${sourceName}`);
      for (const edge of branch) {
        assert.ok(
          edge && typeof edge.node === 'string' && nodeNames.has(edge.node),
          `Connection target from ${sourceName} references unknown node: ${edge?.node}`,
        );
      }
    }
  }
}

console.log(`Static validation passed: ${REQUIRED_FILES.length} files, ${workflow.nodes.length} nodes verified.`);
