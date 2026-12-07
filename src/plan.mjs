import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const MANAGED_ACTIONS = new Set([
  'no-op', 'create', 'read', 'update', 'delete', 'delete,create', 'create,delete',
]);

const UNSUPPORTED_DATABASE_TYPES = new Set([
  'aws_rds_cluster', 'aws_rds_cluster_instance', 'aws_rds_global_cluster', 'aws_rds_shard_group',
]);

const VAULT_TYPES = new Set(['aws_backup_vault', 'aws_backup_logically_air_gapped_vault']);
const VAULT_CONTROL_TYPES = new Set(['aws_backup_vault_lock_configuration', 'aws_backup_vault_policy']);
// Policy resources can write an existing dependency even when Terraform calls the action a create.
const ATTACHMENT_TYPES = new Set([...VAULT_CONTROL_TYPES, 'aws_kms_key_policy']);
const SNAPSHOT_TYPES = new Set(['aws_db_snapshot', 'aws_db_snapshot_copy']);
const KEY_TYPES = new Set([
  'aws_kms_key', 'aws_kms_key_policy', 'aws_kms_external_key', 'aws_kms_replica_key',
  'aws_kms_replica_external_key', 'aws_kms_grant',
]);
const AWS_PROVIDERS = new Set(['registry.terraform.io/hashicorp/aws', 'registry.opentofu.org/hashicorp/aws']);

const NAME = String.raw`[\p{ID_Start}_][\p{ID_Continue}-]*`;
const HCL_STRING = String.raw`"(?:\$\$\{|%%\{|[$%](?!\{)|[^"\\$%\p{C}\p{Zl}\p{Zp}]|\\(?:["\\nrt]|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}))*"`;
const INDEX = String.raw`(?:\[(?:[0-9]+|${HCL_STRING})\])?`;
const RESOURCE_ADDRESS = new RegExp(String.raw`^(?:module\.${NAME}${INDEX}\.)*(${NAME})\.${NAME}${INDEX}$`, 'u');
const STRING_INDEX = new RegExp(String.raw`\[(${HCL_STRING})\]`, 'gu');
const PLAIN_KEY = /^[A-Za-z0-9_.-]{0,80}$/u;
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

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function reviewAddress(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const match = RESOURCE_ADDRESS.exec(value);
  if (!match) return null;
  const type = match[1];
  const display = value.replace(STRING_INDEX, (index, keyToken) => {
    const label = keyToken.slice(1, -1);
    return PLAIN_KEY.test(label) ? index : '["redacted#' + sha256(label) + '"]';
  });
  // Keep long module paths within the report's display limit without collapsing their identities.
  return { type, address: display.length <= 400 ? display : type.slice(0, 200) + '.redacted_address["path#' + sha256(value) + '"]' };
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

function masked(mask, key) {
  return mask === true || (isRecord(mask) && Boolean(mask[key]));
}

function field(change, key, state = 'before') {
  if (masked(change[state + '_sensitive'], key) || (state === 'after' && masked(change.after_unknown, key))) {
    return undefined;
  }
  return change[state]?.[key];
}

function isDescriptionOnlyKmsUpdate(type, action, change) {
  if (type !== 'aws_kms_key' || action !== 'update' || !isRecord(change.before) || !isRecord(change.after) ||
      !isRecord(change.after_unknown)) return false;
  const { description: previous, ...before } = change.before;
  const { description: next, ...after } = change.after;
  // KMS description is provider metadata. Tags may control access through ABAC.
  return typeof previous === 'string' && typeof next === 'string' && previous !== next &&
    Object.entries(change.after_unknown).every(([key, value]) => key === 'description' || value === false) &&
    isDeepStrictEqual(before, after);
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

function inspectDependency(resource, address, state) {
  const { type, change } = resource;
  const result = { address, type };

  if (VAULT_TYPES.has(type) || VAULT_CONTROL_TYPES.has(type)) {
    const isVault = VAULT_TYPES.has(type);
    const arnField = isVault ? 'arn' : 'backup_vault_arn';
    const nameField = isVault ? 'name' : 'backup_vault_name';
    const arn = safeIdentifier(field(change, arnField, state), VAULT_ARN, 256);
    const name = safeIdentifier(field(change, nameField, state), VAULT_NAME, 50);
    if (arn && name && arn.split(':').at(-1) !== name) return result;
    if (arn) result.arn = arn;
    if (name) result.name = name;
    return result;
  }

  if (SNAPSHOT_TYPES.has(type)) {
    const arn = safeIdentifier(field(change, 'db_snapshot_arn', state), SNAPSHOT_ARN, 384);
    if (arn) result.arn = arn;
    return result;
  }

  const value = field(change, 'key_id', state);
  const resourceArn = safeIdentifier(field(change, 'arn', state), KMS_ARN, 256);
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
    const parsed = isRecord(resource) && reviewAddress(resource.address);
    if (!parsed || parsed.type !== resource.type || resource.mode !== 'managed' || !isRecord(resource.change)) {
      issues.push(issue('MALFORMED_RESOURCE_CHANGE'));
      continue;
    }

    const { type, provider_name, change } = resource;
    const { address } = parsed;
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
    const readsBefore = isDependency && (isDelete || action === 'update');
    const writesAttachment = ATTACHMENT_TYPES.has(type) && (actions.includes('create') || action === 'update');
    const replacesDependency = isDependency && isDelete && actions.includes('create');
    if (readsBefore || writesAttachment) {
      if (!isSupportedProvider || (readsBefore && !isRecord(change.before))) {
        issues.push(issue('MALFORMED_RESOURCE_CHANGE', address));
        continue;
      }
      if (!isDescriptionOnlyKmsUpdate(type, action, change)) {
        const prior = readsBefore ? inspectDependency(resource, address, 'before') : undefined;
        if (prior) dependencyChanges.push(prior);
        // Keep both destinations of a reassociated policy. A created physical resource
        // whose new identity is not resolved cannot be matched to an existing backup.
        if ((writesAttachment && (change.after !== undefined || action !== 'update')) ||
            (replacesDependency && isRecord(change.after))) {
          const next = inspectDependency(resource, address, 'after');
          const identifiable = Boolean(next.arn || next.name || next.keyId);
          if ((writesAttachment || identifiable) && !isDeepStrictEqual(prior, next)) dependencyChanges.push(next);
        }
      }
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
