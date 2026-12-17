export class GatewayError extends Error {
  constructor(
    message: string,
    readonly statusCode = 500,
    readonly code = "GATEWAY_ERROR"
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

export class AuthenticationError extends GatewayError {
  constructor(message = "A valid bearer token is required") {
    super(message, 401, "AUTHENTICATION_FAILED");
  }
}

export class AuthorizationError extends GatewayError {
  constructor(message = "The operation is not authorized") {
    super(message, 403, "AUTHORIZATION_FAILED");
  }
}

export class CredentialError extends GatewayError {
  constructor(message = "Jenkins credentials are unavailable") {
    super(message, 503, "CREDENTIAL_UNAVAILABLE");
  }
}

export class ConfigurationError extends GatewayError {
  constructor(message: string) {
    super(message, 500, "CONFIGURATION_ERROR");
  }
}

export function publicError(error: unknown): { error: string; code: string; statusCode: number } {
  if (error instanceof GatewayError) {
    return { error: error.message, code: error.code, statusCode: error.statusCode };
  }
  return { error: "An unexpected gateway error occurred", code: "INTERNAL_ERROR", statusCode: 500 };
}
