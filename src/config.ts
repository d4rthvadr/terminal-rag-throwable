import { Data, Effect, Schema } from 'effect';

const CloudflareConfigSchema = Schema.Struct({
  accountId: Schema.String,
  apiToken: Schema.String,
});

export interface CloudflareConfig {
  readonly accountId: string;
  readonly apiToken: string;
}

export class ConfigurationFailure extends Data.TaggedError('ConfigurationFailure')<{
  readonly reason:
    'missing_account_id' | 'invalid_account_id' | 'missing_api_token' | 'invalid_configuration';
}> {}

export function loadConfig(
  environment: NodeJS.ProcessEnv,
): Effect.Effect<CloudflareConfig, ConfigurationFailure> {
  return Effect.try({
    try: () => {
      const accountId = environment.CLOUDFLARE_ACCOUNT_ID;
      if (accountId === undefined || accountId.trim().length === 0) {
        throw new ConfigurationFailure({ reason: 'missing_account_id' });
      }
      if (!/^[\da-f]{32}$/i.test(accountId)) {
        throw new ConfigurationFailure({ reason: 'invalid_account_id' });
      }

      const apiToken = environment.CLOUDFLARE_API_TOKEN;
      if (apiToken === undefined || apiToken.trim().length === 0) {
        throw new ConfigurationFailure({ reason: 'missing_api_token' });
      }

      return Schema.decodeUnknownSync(CloudflareConfigSchema)({ accountId, apiToken });
    },
    catch: (cause) =>
      cause instanceof ConfigurationFailure
        ? cause
        : new ConfigurationFailure({ reason: 'invalid_configuration' }),
  });
}
