/** dsh-v0.2.3-alpha.4 / da0d9842537f4ce472691d53ad9467eaa5a0b0a8: Settings Controller ModelCatalog. */
export const alpha234Catalog = {
  default: { provider: 'fixture-provider', model: 'fixture-model' },
  routableProviders: ['fixture-provider'],
  groups: [
    { id: 'fixture-provider', name: 'Fixture', models: [{ id: 'fixture-model', name: 'Fixture model' }] },
  ],
  failures: [{ id: 'offline-provider', name: 'Offline fixture', message: 'Catalogue unavailable' }],
} as const
