import { readFileSync } from 'node:fs';
import type { OpenAPIObject } from '@nestjs/swagger';

type Schema = NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>[string];
type SchemaObject = Exclude<Schema, { $ref: string }>;
type OperationObject = NonNullable<OpenAPIObject['paths'][string]['get']>;
type ResponseObject = Exclude<NonNullable<OperationObject['responses'][string]>, { $ref: string }>;

export interface HttpExchange {
  method: string;
  /** Caminho da rota como o Fastify a registra: `/events/:id`. */
  routePath: string;
  statusCode: number;
  body: unknown;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** O contrato versionado, o mesmo arquivo de que o front gera os tipos. */
export function readOpenApiContract(): OpenAPIObject {
  return JSON.parse(readFileSync('docs/openapi.json', 'utf8')) as OpenAPIObject;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeOf(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

function matchesType(type: unknown, value: unknown): boolean {
  if (type === 'integer') {
    return Number.isInteger(value);
  }
  return typeOf(value) === type;
}

function resolveSchema(contract: OpenAPIObject, schema: Schema): SchemaObject {
  if (!('$ref' in schema)) {
    return schema;
  }

  const name = schema.$ref.split('/').at(-1) ?? '';
  const target = contract.components?.schemas?.[name];

  if (!target) {
    throw new Error(`Schema ausente do contrato: ${schema.$ref}`);
  }

  return resolveSchema(contract, target);
}

function findObjectMismatches(
  contract: OpenAPIObject,
  { properties, required = [], additionalProperties }: SchemaObject,
  value: Record<string, unknown>,
  path: string,
): string[] {
  // Objeto sem propriedades descritas: a rota ainda não tem o corpo no contrato, e não há o que comparar.
  if (!properties) {
    return [];
  }

  const missing = required.filter((key) => !(key in value)).map((key) => `${path}.${key}: falta na resposta`);
  const fields = Object.entries(value).flatMap(([key, item]) => {
    const property = properties[key];

    if (property) {
      return findMismatches(contract, property, item, `${path}.${key}`);
    }

    return additionalProperties ? [] : [`${path}.${key}: não está no contrato`];
  });

  return [...missing, ...fields];
}

/** Onde o valor foge do schema, um texto por diferença; vazio quando o contrato descreve o valor. */
export function findMismatches(contract: OpenAPIObject, declared: Schema, value: unknown, path = 'body'): string[] {
  const schema = resolveSchema(contract, declared);

  if (value === null && schema.nullable) {
    return [];
  }

  if (schema.oneOf) {
    const fits = schema.oneOf.some((option) => findMismatches(contract, option, value, path).length === 0);

    return fits ? [] : [`${path}: não casa com nenhuma das formas do contrato`];
  }

  if (schema.allOf) {
    return schema.allOf.flatMap((part) => findMismatches(contract, part, value, path));
  }

  if (schema.type && !matchesType(schema.type, value)) {
    return [`${path}: o contrato diz ${String(schema.type)}, a resposta traz ${typeOf(value)}`];
  }

  if (schema.enum && !schema.enum.includes(value)) {
    return [`${path}: valor fora da lista do contrato`];
  }

  if (schema.format === 'date-time' && !ISO_INSTANT.test(String(value))) {
    return [`${path}: não é um instante ISO 8601`];
  }

  if (Array.isArray(value)) {
    const { items } = schema;

    return items ? value.flatMap((item, index) => findMismatches(contract, items, item, `${path}[${index}]`)) : [];
  }

  return isRecord(value) ? findObjectMismatches(contract, schema, value, path) : [];
}

/** Compara uma resposta JSON com o que o contrato descreve para a rota e o status. */
export function findResponseMismatches(
  contract: OpenAPIObject,
  { method, routePath, statusCode, body }: HttpExchange,
): string[] {
  const path = routePath.replace(/:(\w+)/g, '{$1}');
  const label = `${method} ${path} → ${statusCode}`;
  const operations = contract.paths[path] as Record<string, OperationObject | undefined> | undefined;
  const responses = operations?.[method.toLowerCase()]?.responses as Record<string, ResponseObject> | undefined;

  if (!responses) {
    return [`${label}: rota fora do contrato`];
  }

  const response = responses[String(statusCode)] ?? (statusCode >= 400 ? responses['default'] : undefined);

  if (!response) {
    return [`${label}: status fora do contrato`];
  }

  const schema = response.content?.['application/json']?.schema;

  return schema ? findMismatches(contract, schema, body).map((mismatch) => `${label}: ${mismatch}`) : [];
}
