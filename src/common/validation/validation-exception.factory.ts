import { BadRequestException } from '@nestjs/common';
import type { ValidationError } from 'class-validator';

/** Um campo recusado pela validação: o caminho completo no payload e a frase para a tela. */
export interface ValidationFieldError {
  field: string;
  message: string;
}

/**
 * Achata os erros do `class-validator` num par caminho/mensagem por restrição violada.
 *
 * O caminho é o completo, com os índices de lista: `coordinator.password`, `congregations.0.name`.
 * Um nó com filhos ainda pode trazer as próprias restrições (`congregations` que não é lista), e
 * elas entram junto com as dos filhos.
 */
export function flattenValidationErrors(errors: ValidationError[], parentPath = ''): ValidationFieldError[] {
  return errors.flatMap((error) => {
    const field = parentPath ? `${parentPath}.${error.property}` : error.property;
    const own = Object.values(error.constraints ?? {}).map((message) => ({ field, message }));
    const nested = flattenValidationErrors(error.children ?? [], field);

    return [...own, ...nested];
  });
}

/**
 * `exceptionFactory` do `ValidationPipe` global (SUC-61).
 *
 * O achatamento padrão do Nest cola o nome da propriedade pai na mensagem do filho: com mensagem em
 * português, `coordinator.A senha deve...`, que não dá para exibir e nem aponta o campo. Aqui a
 * frase vai inteira em `message` — ainda um `string[]`, como no padrão — e o caminho completo de
 * cada campo vai em `fields`, no mesmo formato que o `AllExceptionsFilter` já repassa.
 */
export function validationExceptionFactory(errors: ValidationError[]): BadRequestException {
  const fields = flattenValidationErrors(errors);

  return new BadRequestException({
    statusCode: 400,
    message: fields.map((item) => item.message),
    error: 'Bad Request',
    fields,
  });
}
