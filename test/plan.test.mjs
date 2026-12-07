import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectPlan } from '../src/plan.mjs';

const DATABASE_ARN = 'arn:aws:rds:us-east-1:123456789012:db:orders-prod';
const VAULT_ARN = 'arn:aws:backup:us-east-2:777777777777:backup-vault:protected-db';
const SNAPSHOT_ARN = 'arn:aws:rds:us-east-2:777777777777:snapshot:retirement-copy';
const KEY_ID = '12345678-1234-1234-1234-123456789012';
const KEY_ARN = `arn:aws:kms:us-east-2:777777777777:key/${KEY_ID}`;

function plan(resourceChanges = [], overrides = {}) {
  return { format_version: '1.2', complete: true, applyable: true, resource_changes: resourceChanges, ...overrides };
}

function change(type, actions, before = {}, overrides = {}) {
  return { address: `${type}.example`, mode: 'managed', type, change: { actions, before }, ...overrides };
}

function database(actions, before = {}, overrides = {}) {
  return change('aws_db_instance', actions, {
    identifier: 'orders-prod', arn: DATABASE_ARN, engine: 'postgres', resource_id: 'db-ABCD1',
    password: 'secret-never-in-output', ...before,
  }, overrides);
}

test('extracts exactly the old identity for both deletion orders and a plain deletion', () => {
  for (const actions of [['delete'], ['delete', 'create'], ['create', 'delete']]) {
    const resource = database(actions, {}, { address: 'module.app["prod"].module.storage.aws_db_instance.example[0]' });
    resource.change.after = { arn: 'arn:aws:rds:us-west-1:999999999999:db:orders-next', resource_id: 'db-WRONG' };
    assert.deepEqual(inspectPlan(plan([resource])), {
      targets: [{
        address: resource.address, operation: actions.length === 1 ? 'delete' : 'replace', arn: DATABASE_ARN,
        resourceId: 'db-ABCD1', accountId: '123456789012', region: 'us-east-1',
      }],
      issues: [], dependencyChanges: [],
    });
  }
});

test('ignores data resources and drift, plus nondestructive or unrelated managed changes', () => {
  const unrelated = [database(['update']), change('aws_s3_bucket', ['delete']),
    database(['read'], {}, { mode: 'data' }), change('aws_backup_vault', ['create'])];
  assert.deepEqual(inspectPlan(plan(unrelated, { resource_drift: [database(['delete'])] })), {
    targets: [], issues: [], dependencyChanges: [],
  });
});

test('accepts omitted changes only on a Terraform no-op plan', () => {
  const noChanges = { format_version: '1.2', complete: true, applyable: false, errored: false };
  assert.deepEqual(inspectPlan(noChanges), { targets: [], issues: [], dependencyChanges: [] });
  assert.equal(inspectPlan({ ...noChanges, applyable: true }).issues[0].code, 'INVALID_PLAN');
});

test('rejects incompatible, incomplete, errored and deferred plans without inspecting them', () => {
  for (const [override, expected] of [
    [{ format_version: '2.0' }, 'UNSUPPORTED_PLAN_FORMAT'],
    [{ complete: undefined }, 'INCOMPLETE_PLAN'], [{ complete: false }, 'INCOMPLETE_PLAN'],
    [{ errored: true }, 'INCOMPLETE_PLAN'], [{ deferred_changes: [{}] }, 'INCOMPLETE_PLAN'],
    [{ deferred_action_invocations: [{}] }, 'UNSUPPORTED_ACTION_INVOCATION'],
    [{ action_invocations: [{}] }, 'UNSUPPORTED_ACTION_INVOCATION'],
  ]) {
    const result = inspectPlan(plan([database(['delete'])], override));
    assert.deepEqual(result.targets, []);
    assert.deepEqual(result.issues, [{ code: expected }]);
  }
  assert.deepEqual(inspectPlan(null).issues, [{ code: 'INVALID_PLAN' }]);
  assert.equal(inspectPlan(plan([database(['delete'])], { applyable: false })).issues[0].code, 'INCOMPLETE_PLAN');
});

test('rejects unsupported database shapes and unsafe or contradictory identity', () => {
  const result = inspectPlan(plan([
    change('aws_rds_cluster', ['delete']), database(['delete'], { engine: 'mysql' }),
    database(['delete'], { replicate_source_db: 'source' }), database(['delete'], { replicas: ['replica'] }),
    database(['delete'], { db_cluster_identifier: 'cluster' }),
    database(['delete'], {}, { provider_name: 'example.org/another/provider' }),
    database(['delete'], { resource_id: '' }), database(['delete'], { identifier: 'wrong-db' }),
    database(['delete'], { region: 'us-west-2' }), database(['delete'], { arn: DATABASE_ARN + '\n' }),
  ]));
  assert.deepEqual(result.targets, []);
  assert.deepEqual(result.issues.map(({ code }) => code), [
    ...Array(6).fill('UNSUPPORTED_DATABASE_CHANGE'), ...Array(4).fill('INVALID_TARGET_IDENTITY'),
  ]);
});

test('rejects unknown action combinations and malformed managed changes without printing raw values', () => {
  const badAddress = database(['delete'], {}, { address: 'aws_db_instance.example\nsecret' });
  const badType = database(['delete'], {}, { address: 'aws_kms_key.example' });
  const result = inspectPlan(plan([
    database(['delete,create']), database(['delete', 'future-action']), database([1]), badAddress, badType, null,
  ]));
  assert.deepEqual(result.issues.map(({ code }) => code), [
    'UNSUPPORTED_RESOURCE_ACTION', 'UNSUPPORTED_RESOURCE_ACTION', 'MALFORMED_RESOURCE_CHANGE',
    'MALFORMED_RESOURCE_CHANGE', 'MALFORMED_RESOURCE_CHANGE', 'MALFORMED_RESOURCE_CHANGE',
  ]);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.ok(!JSON.stringify(result).includes('future-action'));
});

test('returns safe dependency markers without exposing policy text', () => {
  const result = inspectPlan(plan([
    change('aws_backup_vault', ['delete'], { arn: VAULT_ARN, name: 'protected-db' }),
    change('aws_backup_vault_lock_configuration', ['update'], { backup_vault_name: 'protected-db' }),
    change('aws_backup_vault_policy', ['delete'], { backup_vault_arn: VAULT_ARN,
      backup_vault_name: 'protected-db', policy: 'secret-never-in-output' }),
    change('aws_kms_key', ['update'], { arn: KEY_ARN, key_id: KEY_ID }),
    change('aws_kms_key_policy', ['delete'], { key_id: KEY_ARN, policy: 'secret-never-in-output' }),
    change('aws_kms_key_policy', ['update'], { key_id: 'alias/unknown' }),
  ]));
  assert.deepEqual(result.dependencyChanges, [
    { address: 'aws_backup_vault.example', type: 'aws_backup_vault', arn: VAULT_ARN, name: 'protected-db' },
    { address: 'aws_backup_vault_lock_configuration.example', type: 'aws_backup_vault_lock_configuration', name: 'protected-db' },
    { address: 'aws_backup_vault_policy.example', type: 'aws_backup_vault_policy', arn: VAULT_ARN, name: 'protected-db' },
    { address: 'aws_kms_key.example', type: 'aws_kms_key', arn: KEY_ARN, keyId: KEY_ID },
    { address: 'aws_kms_key_policy.example', type: 'aws_kms_key_policy', arn: KEY_ARN, keyId: KEY_ID },
    { address: 'aws_kms_key_policy.example', type: 'aws_kms_key_policy' },
  ]);
  assert.deepEqual(result.issues, []);
  assert.ok(!JSON.stringify(result).includes('secret'));
});

test('observes destructive and update changes to the exact RDS snapshot or copy', () => {
  const direct = change('aws_db_snapshot', ['delete'], { db_snapshot_arn: SNAPSHOT_ARN });
  const copy = change('aws_db_snapshot_copy', ['create', 'delete'], {
    db_snapshot_arn: SNAPSHOT_ARN, source_db_snapshot_identifier: 'arn:aws:rds:us-east-1:123456789012:snapshot:source',
  });
  const unreadableCopy = change('aws_db_snapshot_copy', ['update'], {
    db_snapshot_arn: SNAPSHOT_ARN, source_db_snapshot_identifier: SNAPSHOT_ARN,
  }, { address: 'aws_db_snapshot_copy.unreadable' });
  unreadableCopy.change.before_sensitive = { db_snapshot_arn: true };
  const sourceOnly = change('aws_db_snapshot_copy', ['delete'], { source_db_snapshot_identifier: SNAPSHOT_ARN }, {
    address: 'aws_db_snapshot_copy.source_only',
  });
  const other = change('aws_db_snapshot', ['update'], { db_snapshot_arn: 'arn:aws:rds:us-east-2:777777777777:cluster-snapshot:foo' }, {
    address: 'aws_db_snapshot.invalid',
  });
  const result = inspectPlan(plan([direct, copy, unreadableCopy, sourceOnly, other, change('aws_db_snapshot', ['create'])]));
  assert.deepEqual(result.dependencyChanges, [
    { address: direct.address, type: direct.type, arn: SNAPSHOT_ARN },
    { address: copy.address, type: copy.type, arn: SNAPSHOT_ARN },
    { address: unreadableCopy.address, type: unreadableCopy.type },
    { address: sourceOnly.address, type: sourceOnly.type },
    { address: other.address, type: other.type },
  ]);
  assert.deepEqual(result.issues, []);
});

test('observes the dedicated air-gapped vault and each supported encryption key type', () => {
  const vault = change('aws_backup_logically_air_gapped_vault', ['delete'], { arn: VAULT_ARN, name: 'protected-db' });
  const replica = change('aws_kms_replica_key', ['delete'], { arn: KEY_ARN, key_id: KEY_ID });
  const external = change('aws_kms_external_key', ['update'], { arn: KEY_ARN, key_material_base64: 'private-key-material' });
  const externalReplica = change('aws_kms_replica_external_key', ['update'], { arn: KEY_ARN });
  const grant = change('aws_kms_grant', ['delete'], { key_id: KEY_ARN, grant_token: 'private-grant-token' });
  const conflicts = change('aws_kms_replica_key', ['delete'], {
    arn: KEY_ARN, key_id: KEY_ARN.replace('us-east-2', 'us-west-2'),
  }, { address: 'aws_kms_replica_key.conflicts' });
  const result = inspectPlan(plan([vault, replica, external, externalReplica, grant, conflicts]));
  assert.deepEqual(result.dependencyChanges, [
    { address: vault.address, type: vault.type, arn: VAULT_ARN, name: 'protected-db' },
    ...[replica, external, externalReplica, grant].map(dependency => ({
      address: dependency.address, type: dependency.type, arn: KEY_ARN, keyId: KEY_ID,
    })),
    { address: conflicts.address, type: conflicts.type },
  ]);
  assert.deepEqual(result.issues, []);
  assert.ok(!JSON.stringify(result).includes('private-'));
});

test('does not expose allowlisted identifiers explicitly marked sensitive in Terraform', () => {
  const resource = database(['delete']);
  resource.change.before_sensitive = { arn: true, password: true };
  const dependency = change('aws_backup_vault', ['update'], { name: 'protected-db' });
  dependency.change.before_sensitive = { name: true };
  const result = inspectPlan(plan([resource, dependency]));
  assert.deepEqual(result.issues, [{ code: 'INVALID_TARGET_IDENTITY', address: resource.address }]);
  assert.deepEqual(result.dependencyChanges, [{ address: dependency.address, type: dependency.type }]);
  assert.ok(!JSON.stringify(result).includes('protected-db'));
  assert.ok(!JSON.stringify(result).includes('orders-prod'));
});

function withAfter(resource, after, afterUnknown = {}) {
  return { ...resource, change: { ...resource.change, after, after_unknown: afterUnknown } };
}

test('observes policy attachments on create and their new destinations on replacement or update', () => {
  const keyPolicy = withAfter(change('aws_kms_key_policy', ['create'], null), { key_id: KEY_ARN, policy: 'private-policy-text' });
  const vaultPolicy = withAfter(change('aws_backup_vault_policy', ['create'], null), { backup_vault_name: 'protected-db' });
  const vaultLock = withAfter(change('aws_backup_vault_lock_configuration', ['create'], null), { backup_vault_name: 'protected-db' });
  const prev = 'other-vault';
  const reassociated = withAfter(change('aws_backup_vault_policy', ['update'], { backup_vault_name: prev }), {
    backup_vault_name: 'protected-db',
  });
  const replaced = withAfter(change('aws_kms_key_policy', ['delete', 'create'], {
    key_id: 'dbc45d34-1234-1234-1234-123456789012',
  }), { key_id: KEY_ARN });
  const result = inspectPlan(plan([keyPolicy, vaultPolicy, vaultLock, reassociated, replaced]));
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.dependencyChanges, [
    { address: keyPolicy.address, type: keyPolicy.type, arn: KEY_ARN, keyId: KEY_ID },
    { address: vaultPolicy.address, type: vaultPolicy.type, name: 'protected-db' },
    { address: vaultLock.address, type: vaultLock.type, name: 'protected-db' },
    { address: reassociated.address, type: reassociated.type, name: prev },
    { address: reassociated.address, type: reassociated.type, name: 'protected-db' },
    { address: replaced.address, type: replaced.type, keyId: 'dbc45d34-1234-1234-1234-123456789012' },
    { address: replaced.address, type: replaced.type, arn: KEY_ARN, keyId: KEY_ID },
  ]);
  assert.ok(!JSON.stringify(result).includes('private-policy-text'));
});

test('retains uncertainty when a new policy attachment target is unknown or sensitive', () => {
  const unknown = withAfter(change('aws_kms_key_policy', ['create'], null), { key_id: KEY_ARN }, { key_id: true });
  const sensitive = withAfter(change('aws_backup_vault_policy', ['create'], null), { backup_vault_name: 'protected-db' });
  sensitive.change.after_sensitive = { backup_vault_name: true };
  assert.deepEqual(inspectPlan(plan([unknown, sensitive])).dependencyChanges, [
    { address: unknown.address, type: unknown.type },
    { address: sensitive.address, type: sensitive.type },
  ]);
});

test('observes both resolved physical identities during a dependency replacement', () => {
  const older = 'arn:aws:rds:us-east-2:777777777777:snapshot:other-copy';
  const replacement = withAfter(change('aws_db_snapshot', ['create', 'delete'], { db_snapshot_arn: older }), {
    db_snapshot_arn: SNAPSHOT_ARN,
  });
  assert.deepEqual(inspectPlan(plan([replacement])).dependencyChanges, [
    { address: replacement.address, type: replacement.type, arn: older },
    { address: replacement.address, type: replacement.type, arn: SNAPSHOT_ARN },
  ]);
});

test('ignores only an explicitly description-only KMS update', () => {
  const before = { arn: KEY_ARN, key_id: KEY_ID, description: 'previous', is_enabled: true, tags: { boundary: 'recovery' } };
  const description = { ...before, description: 'next' };
  const onlyDescription = withAfter(change('aws_kms_key', ['update'], before), description);
  assert.deepEqual(inspectPlan(plan([onlyDescription])).dependencyChanges, []);
  for (const [after, unknown] of [
    [{ ...description, is_enabled: false }, {}],
    [{ ...description, tags: { boundary: 'other' } }, {}],
    [description, { policy: true }],
    [description, undefined],
  ]) {
    const resource = withAfter(change('aws_kms_key', ['update'], before), after, unknown);
    if (unknown === undefined) delete resource.change.after_unknown;
    assert.equal(inspectPlan(plan([resource])).dependencyChanges[0].arn, KEY_ARN);
  }
});

test('keeps separate current and deposed database identities sharing a Terraform address', () => {
  const current = database(['delete']);
  const old = database(['delete'], { resource_id: 'db-PREVIOUS' }, { deposed: 'deadbeef' });
  const { targets } = inspectPlan(plan([current, old]));
  assert.deepEqual(targets.map(({ address }) => address), [current.address, current.address]);
  assert.deepEqual(targets.map(({ resourceId }) => resourceId), ['db-ABCD1', 'db-PREVIOUS']);
});

test('accepts valid email and path-style for_each keys without exposing them in reports', () => {
  const user = change('aws_iam_user', ['no-op'], {}, { address: 'aws_iam_user.members["oncall@example.com"]' });
  const first = database(['delete'], {}, { address: 'module.recovery["team/a"].aws_db_instance.orders["oncall@example.com"]' });
  const next = { ...first, address: first.address.replace('team/a', 'team/b') };
  const firstAddress = inspectPlan(plan([user, first])).targets[0].address;
  const report = inspectPlan(plan([user, first, next]));
  assert.deepEqual(report.issues, []);
  assert.match(firstAddress, /^module\.recovery\["redacted#[a-f0-9]{64}"\]\.aws_db_instance\.orders\["redacted#[a-f0-9]{64}"\]$/u);
  assert.equal(report.targets[0].address, firstAddress);
  assert.notEqual(report.targets[1].address, firstAddress);
  assert.doesNotMatch(JSON.stringify(report), /oncall|example\.com|team\/[ab]/u);
});

test('redacts HCL key escapes and markup without allowing injected address structure or raw controls', () => {
  const display = 'module.storage["<script>alert(7)</script>\\n"].aws_db_instance.orders[0]';
  const valid = database(['delete'], {}, { address: display });
  const bogusEscape = database(['delete'], {}, { address: display.replace('\\n', '\\q') });
  const rawControl = database(['delete'], {}, { address: display.replace('\\n', '\n') });
  const malformed = database(['delete'], {}, {
    address: 'module.storage["bad"].aws_db_instance.orders[0].unexpected',
  });
  const unsigned = inspectPlan(plan([valid, bogusEscape, rawControl, malformed]));
  assert.equal(unsigned.targets.length, 1);
  assert.match(unsigned.targets[0].address, /^module\.storage\["redacted#[a-f0-9]{64}"\]\.aws_db_instance\.orders\[0\]$/u);
  assert.deepEqual(unsigned.issues, Array.from({ length: 3 }, () => ({ code: 'MALFORMED_RESOURCE_CHANGE' })));
  assert.doesNotMatch(JSON.stringify(unsigned), /script|alert|unexpected/u);
});

test('keeps long redacted module paths within the display limit while retaining stable identity', () => {
  const make = key => database(['delete'], {}, {
    address: ('module.inner["' + key + '"].').repeat(9) + 'aws_db_instance.orders',
  });
  const { targets } = inspectPlan(plan([make('large/team'), make('other/team')]));
  assert.equal(targets.length, 2);
  assert.match(targets[0].address, /^aws_db_instance\.redacted_address\["path#[a-f0-9]{64}"\]$/u);
  assert.notEqual(targets[0].address, targets[1].address);
});
