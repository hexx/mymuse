import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

/**
 * Google's Workspace MCP servers take a pre-registered OAuth client — no
 * dynamic client registration — so the built-in provider cannot be used. This
 * one presents the client Muse created in the Google Cloud console and mints
 * access tokens from a refresh token kept as a Worker secret, caching them in
 * the object's storage until they are close to expiry.
 */
type ProviderDeps = {
	readonly clientId: string;
	readonly clientSecret: string;
	readonly refreshToken: string;
	readonly callbackUrl: string;
	readonly read: (key: string) => Promise<unknown>;
	readonly write: (key: string, value: unknown) => Promise<void>;
};

const CACHE_KEY = "google.access";
const CACHE_SKEW_MS = 60_000;

export class GoogleOAuthProvider {
	authUrl: string | undefined = undefined;
	clientId: string | undefined;
	serverId: string | undefined;
	readonly #deps: ProviderDeps;

	constructor(deps: ProviderDeps) {
		this.#deps = deps;
		this.clientId = deps.clientId;
	}

	get redirectUrl(): string {
		return this.#deps.callbackUrl;
	}

	get clientMetadata() {
		return {
			client_name: "mymuse",
			redirect_uris: [this.#deps.callbackUrl],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "client_secret_post",
		};
	}

	/** Pre-registered in the Google Cloud console, so this is static. */
	async clientInformation(): Promise<OAuthClientInformationMixed> {
		return { client_id: this.#deps.clientId, client_secret: this.#deps.clientSecret };
	}

	async tokens(): Promise<OAuthTokens> {
		const cached = (await this.#deps.read(CACHE_KEY)) as
			| { access: string; expires: number }
			| undefined;
		if (cached && cached.expires > Date.now() + CACHE_SKEW_MS) {
			return { access_token: cached.access, token_type: "Bearer", expires_in: Math.floor((cached.expires - Date.now()) / 1000) };
		}

		const response = await fetch("https://oauth2.googleapis.com/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				client_id: this.#deps.clientId,
				client_secret: this.#deps.clientSecret,
				grant_type: "refresh_token",
				refresh_token: this.#deps.refreshToken,
			}),
		});
		if (!response.ok) {
			throw new Error(`Google のトークン更新に失敗しました: ${response.status}`);
		}
		const json = (await response.json()) as { access_token: string; expires_in: number };
		const expires = Date.now() + json.expires_in * 1000;
		await this.#deps.write(CACHE_KEY, { access: json.access_token, expires });
		return { access_token: json.access_token, token_type: "Bearer", expires_in: json.expires_in };
	}

	/**
	 * Never reached in practice: the provider always has tokens, so the SDK does
	 * not start an authorization flow. If it ever does, the Owner has to run
	 * `mymuse auth` where a browser and a loopback port exist.
	 */
	async redirectToAuthorization(url: URL): Promise<void> {
		this.authUrl = url.toString();
		throw new Error(
			"Google の再認可が必要です。ローカルで `mymuse auth` を実行し、refresh token を更新してください。",
		);
	}

	/** Muse mints its own tokens, so the SDK never has any to save. */
	async saveTokens(): Promise<void> {}

	async codeVerifier(): Promise<string> {
		return "";
	}

	async saveCodeVerifier(): Promise<void> {}

	async checkState(): Promise<{ valid: boolean }> {
		return { valid: true };
	}

	async consumeState(): Promise<void> {}

	async deleteCodeVerifier(): Promise<void> {}
}
