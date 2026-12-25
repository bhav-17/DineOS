import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const directory = 'supabase/migrations';
const namePattern = /^(\d{5})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;

function runGit(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(result.stderr || ('git ' + args.join(' ') + ' failed'));
  }
  return result.stdout.trim();
}

function versionsFromPaths(paths) {
  const versions = new Map();
  for (const path of paths) {
    const file = path.split('/').at(-1);
    const match = file?.match(namePattern);
    if (!match) {
      throw new Error('Invalid migration filename: ' + path + '. Expected 00000_description.sql.');
    }
    const version = Number(match[1]);
    const previous = versions.get(version);
    if (previous) {
      throw new Error('Duplicate migration version ' + match[1] + ': ' + previous + ' and ' + path);
    }
    versions.set(version, path);
  }
  return versions;
}

const files = readdirSync(directory)
  .filter((file) => file.endsWith('.sql'))
  .map((file) => directory + '/' + file)
  .sort();
const current = versionsFromPaths(files);

const baseRef = process.env.GITHUB_BASE_REF;
if (baseRef) {
  const baseFiles = runGit([
    'ls-tree', '-r', '--name-only', 'origin/' + baseRef, '--', directory,
  ]).split('\n').filter(Boolean);
  const baseVersions = versionsFromPaths(baseFiles);
  const latestBaseVersion = Math.max(0, ...baseVersions.keys());
  const changed = runGit([
    'diff', '--name-status', '--find-renames',
    'origin/' + baseRef + '...HEAD', '--', directory,
  ]);

  for (const line of changed.split('\n').filter(Boolean)) {
    const [status, firstPath, secondPath] = line.split('\t');
    const addedPath = status === 'A' ? firstPath
      : status?.startsWith('R') ? secondPath
      : null;
    if (!addedPath) continue;

    const match = addedPath.split('/').at(-1)?.match(namePattern);
    if (!match) throw new Error('Invalid added migration filename: ' + addedPath);
    const version = Number(match[1]);
    if (version <= latestBaseVersion) {
      throw new Error(
        'New migration ' + addedPath + ' must use a version greater than ' +
        String(latestBaseVersion).padStart(5, '0') + ' on ' + baseRef + '.'
      );
    }
  }
}

console.log('Validated ' + current.size + ' Supabase migration files: unique versions and valid filenames.');
