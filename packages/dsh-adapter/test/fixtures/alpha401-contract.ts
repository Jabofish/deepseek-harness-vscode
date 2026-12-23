/** dsh-v0.4.0-alpha.1 / e018ed8b99eca2bef24dcd5299146e4e9ab002c4.
 * workspace-controller/src/types.ts and session-environment/src/index.ts.
 * All identifiers and directories are synthetic.
 */
export const environment = {
  environmentId: 'env-a',
  resources: [
    { kind: 'dir', path: '/project' },
    { kind: 'dir', path: '/secondary' },
  ],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
}
export const workspace = {
  defaultEnvironmentId: environment.environmentId,
  workspaceId: 'project-a',
  title: 'Fixture',
  path: '/project',
  sessionIds: [],
  createdAt: environment.createdAt,
  updatedAt: environment.updatedAt,
}
export const baseline = {
  items: [workspace],
  environments: [environment],
  archivedSessionIds: [],
  pinnedSessionIds: [],
}
export const changed = {
  type: 'environment/change',
  seq: 1,
  time: 100,
  data: { id: environment.environmentId },
}
