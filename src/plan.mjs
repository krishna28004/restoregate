const MANAGED_ACTIONS = new Set([
  'no-op', 'create', 'read', 'update', 'delete', 'delete,create', 'create,delete',
]);

const UNSUPPORTED_DATABASE_TYPES = new Set([
  'aws_rds_cluster', 'aws_rds_cluster_instance', 'aws_rds_global_cluster', 'aws_rds_shard_group',
]);

const VAULT_TYPES = new Set(['aws_backup_vault', 'aws_backup_logically_air_gapped_vault']);
const VAULT_CONTROL_TYPES = new Set(['aws_backup_vault_lock_configuration', 'aws_backup_vault_policy']);
const SNAPSHOT_TYPES = new Set(['aws_db_snapshot', 'aws_db_snapshot_copy']);
const KEY_TYPES = new Set([
  'aws_kms_key', 'aws_kms_key_policy', 'aws_kms_external_key', 'aws_kms_replica_key',
  'aws_kms_replica_external_key', 'aws_kms_grant',
]);
const AWS_PROVIDERS = new Set(['registry.terraform.io/hashicorp/aws', 'registry.opentofu.org/hashicorp/aws']);

const NAME = '[a-zA-Z_][a-zA-Z0-9_-]*';
const INDEX = '(?:\\[(?:[0-9]+|"[a-zA-Z0-9_.-]{0,80}")\\])?';
const RESOURCE_ADDRESS = new RegExp(`^(?:module\\.${NAME}${INDEX}\\.)*(${NAME})\\.${NAME}${INDEX}$`);
const ARN_PREFIX = 'arn:aws(?:-[a-z][a-z0-9-]*)?';
const ARN_REGION = '[a-z]{2,4}(?:-[a-z0-9]+)+-[0-9]+';
const DB_NAME = '[a-z][a-z0-9]*(?:-[a-z0-9]+)*';
const RDS_ARN = new RegExp(`^${ARN_PREFIX}:rds:(${ARN_REGION}):([0-9]{12}):db:(${DB_NAME})$`);
const SNAPSHOT_ARN = new RegExp(`^${ARN_PREFIX}:rds:${ARN_REGION}:[0-9]{12}:snapshot:(?:awsbackup:|rds:)?[A-Za-z0-9][A-Za-z0-9._-]{0,255}$`);
const VAULT_NAME = /^[a-zA-Z0-9_-]{2,50}$/;
const VAULT_ARN = new RegExp(`^${ARN_PREFIX}:backup:${ARN_REGION}:[0-9]{12}:backup-vault:[a-zA-Z0-9_-]{2,50}$`);
const KMS_ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/;
const KMS_ARN = new RegExp(`^${ARN_PREFIX}:kms:${ARN_REGION}:[0-9]{12}:key/(${KMS_ID.source.slice(1, -1)})$`);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeMatch(value, pattern, maxLength) {
  if (typeof value !== 'string' || value.length > maxLength || /[\u0000-\u001f\u007f]/u.test(value)) {
    return null;
  }
  return pattern.exec(value);
}

function safeIdentifier(value, pattern, maxLength) {
  return safeMatch(value, pattern, maxLength)?.[0];
}

function isAbsentOrEmptyArray(value) {
  return value === undefined || (Array.isArray(value) && value.length === 0);
}

function issue(code, address) {
  return address === undefined ? { code } : { code, address };
}

function field(change, key) {
  const sensitive = change.before_sensitive;
  if (sensitive === true || (isRecord(sensitive) && sensitive[key])) return undefined;
  return change.before?.[key];
}

function hasValue(value) {
  return value !== undefined && value !== null && value !== '';
}

function hasReplicas(value) {
  return hasValue(value) && !(Array.isArray(value) && value.length === 0);
}

function inspectTarget(resource, address, operation) {
  const { change } = resource;
  if (!isRecord(change.before)) return issue('INVALID_TARGET_IDENTITY', address);
  if (field(change, 'engine') !== 'postgres' || hasValue(change.before.replicate_source_db) ||
      hasValue(change.before.db_cluster_identifier) || hasValue(change.before.cluster_identifier) ||
      hasReplicas(change.before.replicas)) {
    return issue('UNSUPPORTED_DATABASE_CHANGE', address);
  }

  const arn = field(change, 'arn');
  const match = safeMatch(arn, RDS_ARN, 256);
  const resourceId = safeIdentifier(field(change, 'resource_id'), /^db-[a-zA-Z0-9]+$/, 100);
  if (!match || !resourceId) return issue('INVALID_TARGET_IDENTITY', address);

  const [, region, accountId, identifier] = match;
  if (identifier.length > 63 ||
      (hasValue(change.before.identifier) && change.before.identifier !== identifier) ||
      (hasValue(change.before.region) && change.before.region !== region)) {
    return issue('INVALID_TARGET_IDENTITY', address);
  }

  return { address, operation, arn, resourceId, accountId, region };
}

function inspectDependency(resource, address) {
  const { type, change } = resource;
  const result = { address, type };

  if (VAULT_TYPES.has(type) || VAULT_CONTROL_TYPES.has(type)) {
    const isVault = VAULT_TYPES.has(type);
    const arnField = isVault ? 'arn' : 'backup_vault_arn';
    const nameField = isVault ? 'name' : 'backup_vault_name';
    const arn = safeIdentifier(field(change, arnField), VAULT_ARN, 256);
    const name = safeIdentifier(field(change, nameField), VAULT_NAME, 50);
    if (arn && name && arn.split(':').at(-1) !== name) return result;
    if (arn) result.arn = arn;
    if (name) result.name = name;
    return result;
  }

  if (SNAPSHOT_TYPES.has(type)) {
    const arn = safeIdentifier(field(change, 'db_snapshot_arn'), SNAPSHOT_ARN, 384);
    if (arn) result.arn = arn;
    return result;
  }

  const value = field(change, 'key_id');
  const resourceArn = safeIdentifier(field(change, 'arn'), KMS_ARN, 256);
  const keyIdArn = safeIdentifier(value, KMS_ARN, 256);
  if (resourceArn && keyIdArn && resourceArn !== keyIdArn) return result;

  const arn = resourceArn ?? keyIdArn;
  const keyId = safeIdentifier(value, KMS_ID, 36) ?? arn?.split('/').at(-1);
  if (arn && keyId !== arn.split('/').at(-1)) return result;
  if (arn) result.arn = arn;
  if (keyId) result.keyId = keyId;
  return result;
}

/** Inspect a Terraform plan without reading external state or returning raw resource values. */
export function inspectPlan(doc) {
  const targets = [];
  const issues = [];
  const dependencyChanges = [];
  const result = { targets, issues, dependencyChanges };

  if (!isRecord(doc)) {
    issues.push(issue('INVALID_PLAN'));
    return result;
  }
  if (!safeMatch(doc.format_version, /^1\.[0-9]+$/, 16)) {
    issues.push(issue('UNSUPPORTED_PLAN_FORMAT'));
    return result;
  }
  if (doc.complete !== true || (doc.errored !== undefined && doc.errored !== false) ||
      (doc.applyable !== undefined && typeof doc.applyable !== 'boolean') ||
      !isAbsentOrEmptyArray(doc.deferred_changes)) {
    issues.push(issue('INCOMPLETE_PLAN'));
    return result;
  }
  if (!isAbsentOrEmptyArray(doc.action_invocations) || !isAbsentOrEmptyArray(doc.deferred_action_invocations)) {
    issues.push(issue('UNSUPPORTED_ACTION_INVOCATION'));
    return result;
  }
  if (!Array.isArray(doc.resource_changes)) {
    if (doc.resource_changes !== undefined || doc.applyable !== false) issues.push(issue('INVALID_PLAN'));
    return result;
  }

  for (const resource of doc.resource_changes) {
    if (isRecord(resource) && resource.mode === 'data') continue;
    const match = isRecord(resource) && safeMatch(resource.address, RESOURCE_ADDRESS, 400);
    if (!match || match[1] !== resource.type || resource.mode !== 'managed' || !isRecord(resource.change)) {
      issues.push(issue('MALFORMED_RESOURCE_CHANGE'));
      continue;
    }

    const { address, type, provider_name, change } = resource;
    const { actions } = change;
    if (!Array.isArray(actions) || !actions.every((action) => typeof action === 'string')) {
      issues.push(issue('MALFORMED_RESOURCE_CHANGE', address));
      continue;
    }
    const action = actions.join(',');
    if (actions.some((value) => value.includes(',')) || !MANAGED_ACTIONS.has(action)) {
      issues.push(issue('UNSUPPORTED_RESOURCE_ACTION', address));
      continue;
    }
    if (doc.applyable === false && action !== 'no-op' && action !== 'read') {
      issues.push(issue('INCOMPLETE_PLAN', address));
      continue;
    }

    const isDelete = actions.includes('delete');
    const isDependency = VAULT_TYPES.has(type) || VAULT_CONTROL_TYPES.has(type) ||
      SNAPSHOT_TYPES.has(type) || KEY_TYPES.has(type);
    const isSupportedProvider = provider_name === undefined || AWS_PROVIDERS.has(provider_name);
    if (isDependency && (isDelete || action === 'update')) {
      if (!isSupportedProvider || !isRecord(change.before)) {
        issues.push(issue('MALFORMED_RESOURCE_CHANGE', address));
        continue;
      }
      dependencyChanges.push(inspectDependency(resource, address));
    }

    if (!isDelete) continue;
    if (UNSUPPORTED_DATABASE_TYPES.has(type) || (type === 'aws_db_instance' && !isSupportedProvider)) {
      issues.push(issue('UNSUPPORTED_DATABASE_CHANGE', address));
      continue;
    }
    if (type === 'aws_db_instance') {
      const outcome = inspectTarget(resource, address, actions.length === 1 ? 'delete' : 'replace');
      if ('code' in outcome) issues.push(outcome);
      else targets.push(outcome);
    }
  }

  return result;
}
