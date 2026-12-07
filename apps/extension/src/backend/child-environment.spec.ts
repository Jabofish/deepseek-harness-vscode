import { describe, expect, it } from 'vitest'
import { dshRuntimeEnvironment, windowsSystemToolEnvironment, withoutSecrets } from './child-environment.js'

describe('withoutSecrets', () => {
  it('drops credential-bearing variables while keeping ordinary ones', () => {
    const sanitized = withoutSecrets({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      npm_config_registry: 'https://registry.npmjs.org',
      COREPACK_ENABLE_NETWORK: '1',
      DSH_API_KEY: 'secret-dsh',
      GITHUB_TOKEN: 'ghp_secret',
      NPM_TOKEN: 'npm_secret',
      NODE_AUTH_TOKEN: 'node_secret',
      AWS_SECRET_ACCESS_KEY: 'aws_secret',
      AWS_SESSION_TOKEN: 'session_secret',
      MY_PASSWORD: 'hunter2',
      npm_config__authToken: 'registry_auth',
      SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
    })
    expect(sanitized).toMatchObject({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      npm_config_registry: 'https://registry.npmjs.org',
      COREPACK_ENABLE_NETWORK: '1',
    })
    expect(Object.keys(sanitized)).not.toContain('DSH_API_KEY')
    expect(Object.keys(sanitized)).not.toContain('GITHUB_TOKEN')
    expect(Object.keys(sanitized)).not.toContain('NPM_TOKEN')
    expect(Object.keys(sanitized)).not.toContain('NODE_AUTH_TOKEN')
    expect(Object.keys(sanitized)).not.toContain('AWS_SECRET_ACCESS_KEY')
    expect(Object.keys(sanitized)).not.toContain('AWS_SESSION_TOKEN')
    expect(Object.keys(sanitized)).not.toContain('MY_PASSWORD')
    expect(Object.keys(sanitized)).not.toContain('npm_config__authToken')
    expect(Object.keys(sanitized)).not.toContain('SSH_AUTH_SOCK')
  })
})

describe('dshRuntimeEnvironment', () => {
  it('keeps the default DeepSeek key while stripping ambient secrets', () => {
    const environment = dshRuntimeEnvironment({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      DEEPSEEK_API_KEY: 'sk-provider',
      STRIPE_API_KEY: 'sk-unrelated',
      GITHUB_TOKEN: 'ghp_secret',
      NPM_TOKEN: 'npm_secret',
      AWS_SECRET_ACCESS_KEY: 'aws_secret',
      AWS_ACCESS_KEY_ID: 'AKIA_ACCESS',
      MY_PASSWORD: 'hunter2',
      SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
      npm_config__authToken: 'registry_auth',
    })
    expect(environment).toMatchObject({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      DEEPSEEK_API_KEY: 'sk-provider',
    })
    expect(Object.keys(environment)).not.toContain('STRIPE_API_KEY')
    expect(Object.keys(environment)).not.toContain('GITHUB_TOKEN')
    expect(Object.keys(environment)).not.toContain('NPM_TOKEN')
    expect(Object.keys(environment)).not.toContain('AWS_SECRET_ACCESS_KEY')
    expect(Object.keys(environment)).not.toContain('AWS_ACCESS_KEY_ID')
    expect(Object.keys(environment)).not.toContain('MY_PASSWORD')
    expect(Object.keys(environment)).not.toContain('SSH_AUTH_SOCK')
    expect(Object.keys(environment)).not.toContain('npm_config__authToken')
  })

  it('forwards only the explicitly selected custom credentials', () => {
    const environment = dshRuntimeEnvironment({
      DSH_VSCODE_FORWARD_ENV: ' OPENAI_API_KEY, COMPANY_MODEL_TOKEN, * ',
      OPENAI_API_KEY: 'sk-provider',
      COMPANY_MODEL_TOKEN: 'provider-token',
      STRIPE_API_KEY: 'sk-unrelated',
    })
    expect(environment).toEqual({
      OPENAI_API_KEY: 'sk-provider',
      COMPANY_MODEL_TOKEN: 'provider-token',
    })
  })
})

describe('windowsSystemToolEnvironment', () => {
  it('exposes only the system tool allowlist', () => {
    const environment = windowsSystemToolEnvironment()
    expect(environment.SystemRoot).toBeDefined()
    expect(environment.windir).toBeDefined()
    expect(environment.PATH).toBeDefined()
    expect(environment).not.toHaveProperty('PSModulePath')
    expect(environment).not.toHaveProperty('GITHUB_TOKEN')
    expect(environment).not.toHaveProperty('DSH_API_KEY')
  })
})
