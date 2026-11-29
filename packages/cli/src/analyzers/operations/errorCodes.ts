import { ts } from "ts-morph";
import { propertyKeyName, stringValue, unwrapExpression } from "../detectors/astUtils.js";

/** The status or error code a node answers with, when written literally. */

const NEST_EXCEPTIONS: Record<string, string> = {
  BadRequestException: "400",
  UnauthorizedException: "401",
  ForbiddenException: "403",
  NotFoundException: "404",
  ConflictException: "409",
  UnprocessableEntityException: "422",
  InternalServerErrorException: "500"
};
// next/navigation helpers.
const HELPERS: Record<string, string> = {
  notFound: "404", unauthorized: "401", forbidden: "403", redirect: "redirect", permanentRedirect: "redirect"
};
// Adonis response helpers: `response.unauthorized()`.
const RESPONSES: Record<string, string> = {
  badRequest: "400", unauthorized: "401", forbidden: "403", notFound: "404", conflict: "409",
  unprocessableEntity: "422"
};
const ERROR_HELPER = /error|fail|abort|reject/i;
const AUTH_CODE = /^(?:401|403)$|unauthori[sz]ed|unauthenticated|forbidden/i;

export function isAuthCode(code: string): boolean {
  return AUTH_CODE.test(code);
}

export function errorCodeOf(node: ts.Node): string | undefined {
  if (ts.isPropertyAssignment(node)) {
    const key = propertyKeyName(node.name);
    return key === "status" || key === "statusCode" || key === "code" ? statusNumber(node.initializer) : undefined;
  }

  if (ts.isNewExpression(node)) {
    const name = unwrapExpression(node.expression).getText().split(".").pop()!;
    if (!/(?:Error|Exception)$/.test(name)) return undefined;
    if (NEST_EXCEPTIONS[name]) return NEST_EXCEPTIONS[name];
    for (const argument of node.arguments ?? []) {
      const status = statusNumber(argument);
      if (status) return status;
      if (ts.isPropertyAccessExpression(argument) && argument.expression.getText() === "HttpStatus") {
        return argument.name.text;
      }
      if (ts.isObjectLiteralExpression(argument)) {
        for (const property of argument.properties) {
          if (ts.isPropertyAssignment(property) && propertyKeyName(property.name) === "code") {
            return stringValue(property.initializer);
          }
        }
      }
    }
    return undefined;
  }

  // `ctx.status = 401`, `set.status = 400`.
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const target = node.left;
    return ts.isPropertyAccessExpression(target) && /^status(?:Code)?$/.test(target.name.text)
      ? statusNumber(node.right)
      : undefined;
  }

  if (!ts.isCallExpression(node)) return undefined;
  const callee = unwrapExpression(node.expression);

  if (ts.isIdentifier(callee)) {
    if (HELPERS[callee.text]) return HELPERS[callee.text];
    // `error(404)`, `fail(400)` and project helpers such as `jsonError(403, "...")`.
    return ERROR_HELPER.test(callee.text)
      ? node.arguments.map(statusNumber).find((status) => status !== undefined)
      : undefined;
  }
  if (ts.isPropertyAccessExpression(callee)) {
    const method = callee.name.text;
    if (method === "status" || method === "sendStatus" || method === "code") return statusNumber(node.arguments[0]);
    // Koa `ctx.throw(401)` and `ctx.assert(user, 401)`.
    if (method === "throw") return statusNumber(node.arguments[0]);
    if (method === "assert") return statusNumber(node.arguments[1]);
    if (RESPONSES[method] && /(?:^|\.)response$/.test(callee.expression.getText())) return RESPONSES[method];
    // Hono `c.json(body, 401)`.
    if (method === "json" || method === "text") return statusNumber(node.arguments[1]);
  }
  return undefined;
}

function statusNumber(node: ts.Node | undefined): string | undefined {
  return node && ts.isNumericLiteral(node) && /^[45]\d\d$/.test(node.text) ? node.text : undefined;
}
