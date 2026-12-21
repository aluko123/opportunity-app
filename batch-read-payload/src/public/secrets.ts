// Where secrets come from. Local and dev read the environment; the Key Vault provider is added with the Azure setup.
export interface SecretProvider {
  get(name: string): Promise<string | undefined>;
}

export class EnvSecretProvider implements SecretProvider {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}
  async get(name: string): Promise<string | undefined> {
    return this.env[name] || undefined;
  }
}
