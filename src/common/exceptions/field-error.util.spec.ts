import { fieldErrorBody } from './field-error.util';

describe('fieldErrorBody', () => {
  it('deve montar o corpo padrão do projeto com o nome do status e os detalhes', () => {
    expect(fieldErrorBody(422, 'Mensagem', { field: 'days', code: 'X' })).toEqual({
      statusCode: 422,
      message: 'Mensagem',
      error: 'Unprocessable Entity',
      field: 'days',
      code: 'X',
    });
  });

  it('deve nomear o 403', () => {
    expect(fieldErrorBody(403, 'Mensagem', {}).error).toBe('Forbidden');
  });
});
