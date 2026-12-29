import { type ArgumentMetadata, BadRequestException, Injectable, type PipeTransform } from '@nestjs/common';
import type { ValidationFieldError } from './validation-exception.factory';

const NULL_CHARACTER = '\u0000';
const NULL_CHARACTER_MESSAGE = 'O texto contém um caractere inválido';

/** Caminho de cada texto com caractere nulo, no formato de `fields`: `label`, `congregations.0.name`. */
function findNullCharacterPaths(value: unknown, path: string): string[] {
  if (typeof value === 'string') {
    return value.includes(NULL_CHARACTER) ? [path] : [];
  }

  if (typeof value !== 'object' || value === null) {
    return [];
  }

  return Object.entries(value).flatMap(([key, item]) => findNullCharacterPaths(item, path ? `${path}.${key}` : key));
}

/**
 * Pipe global: recusa com `400` o texto com caractere nulo (`\u0000`) no corpo, na query ou na rota.
 *
 * O PostgreSQL não aceita esse caractere em texto, e o erro dele só apareceria na consulta, como `500`.
 */
@Injectable()
export class NullCharacterPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    // `custom` é valor montado pelo servidor, como o de `@CurrentUser()`.
    if (metadata.type === 'custom') {
      return value;
    }

    const fields: ValidationFieldError[] = findNullCharacterPaths(value, metadata.data ?? '').map((field) => ({
      field,
      message: NULL_CHARACTER_MESSAGE,
    }));

    if (fields.length === 0) {
      return value;
    }

    throw new BadRequestException({
      statusCode: 400,
      message: fields.map((item) => item.message),
      error: 'Bad Request',
      fields,
    });
  }
}
