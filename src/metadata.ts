// Marketplace metadata declared in extend.yml. These fields describe how the
// marketplace lists and labels an extension; they are not part of getInfo() and
// never reach the compiled artifact. They sit at the top level so an older
// Extend CLI, which rejects unknown keys inside `extension`, can still build the
// project.

export const MARKETPLACE_CATEGORIES = [
  'blocks',
  'ui',
  'input',
  'audio',
  'graphics',
  'data',
  'network',
  'utility',
  'game',
  'other',
] as const;

export const MARKETPLACE_TARGETS = ['turbowarp', 'penguinmod', 'mistwarp'] as const;

export const MARKETPLACE_TAG_PATTERN = /^[a-z0-9-]{1,24}$/;
export const MARKETPLACE_MAX_TAGS = 8;
export const MARKETPLACE_MAX_CHANGELOG = 4000;

export interface MetadataIssue {
  path: [string, ...string[]];
  message: string;
}

function checkList(
  value: unknown,
  label: string,
  allowed: readonly string[],
  maxItems: number,
  issues: MetadataIssue[],
): void {
  if (!Array.isArray(value)) {
    issues.push({ path: [label], message: `"${label}" must be a list.` });
    return;
  }
  if (value.length === 0 || value.length > maxItems) {
    issues.push({ path: [label], message: `"${label}" must list 1 to ${maxItems} values.` });
  }
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.includes(item)) {
      issues.push({
        path: [label],
        message: `"${label}" values must be one of: ${allowed.join(', ')}.`,
      });
      return;
    }
    if (seen.has(item)) {
      issues.push({ path: [label], message: `"${label}" repeats "${item}".` });
      return;
    }
    seen.add(item);
  }
}

export function marketplaceMetadataIssues(config: Record<string, unknown>): MetadataIssue[] {
  const issues: MetadataIssue[] = [];

  const category = config.category;
  if (category !== undefined && (typeof category !== 'string' || !MARKETPLACE_CATEGORIES.includes(category as never))) {
    issues.push({
      path: ['category'],
      message: `"category" must be one of: ${MARKETPLACE_CATEGORIES.join(', ')}.`,
    });
  }

  const tags = config.tags;
  if (tags !== undefined) {
    if (!Array.isArray(tags) || tags.length > MARKETPLACE_MAX_TAGS) {
      issues.push({
        path: ['tags'],
        message: `"tags" must be a list of at most ${MARKETPLACE_MAX_TAGS} tags.`,
      });
    } else {
      const seen = new Set<string>();
      for (const tag of tags) {
        if (typeof tag !== 'string' || !MARKETPLACE_TAG_PATTERN.test(tag)) {
          issues.push({
            path: ['tags'],
            message: '"tags" values must be 1-24 lower-case letters, digits, or hyphens.',
          });
          break;
        }
        if (seen.has(tag)) {
          issues.push({ path: ['tags'], message: `"tags" repeats "${tag}".` });
          break;
        }
        seen.add(tag);
      }
    }
  }

  if (config.targets !== undefined) {
    checkList(config.targets, 'targets', MARKETPLACE_TARGETS, MARKETPLACE_TARGETS.length, issues);
  }

  if (config.publicSource !== undefined && typeof config.publicSource !== 'boolean') {
    issues.push({ path: ['publicSource'], message: '"publicSource" must be true or false.' });
  }

  if (config.changelog !== undefined) {
    if (typeof config.changelog !== 'string') {
      issues.push({ path: ['changelog'], message: '"changelog" must be text when you set it.' });
    } else if (config.changelog.length > MARKETPLACE_MAX_CHANGELOG) {
      issues.push({
        path: ['changelog'],
        message: `"changelog" must be at most ${MARKETPLACE_MAX_CHANGELOG} characters.`,
      });
    }
  }

  return issues;
}
