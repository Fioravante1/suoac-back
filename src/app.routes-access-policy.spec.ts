import './common/http-testing/set-test-env';
import { Controller, Get, Logger, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from './app.module';
import { AnyRole } from './auth/decorators/any-role.decorator';
import { Public } from './auth/decorators/public.decorator';
import { Roles } from './auth/decorators/roles.decorator';
import { RolesGuard } from './auth/guards/roles.guard';
import { createHttpContractApp } from './common/http-testing/create-http-contract-app';
import { describePolicyProblems, listAppRoutes } from './common/http-testing/list-app-routes';

@Controller('exemplos')
class ExampleController {
  @Get('sem-politica')
  undeclared(): void {}

  @Roles()
  @Get('sem-papel')
  emptyRoles(): void {}

  @Public()
  @AnyRole()
  @Post(':id/ambigua')
  ambiguous(): void {}

  @AnyRole()
  @Get('declarada')
  declared(): void {}
}

@Public()
@Controller(['publica', 'aberta'])
class PublicClassController {
  @Roles('CIRCUIT_COORDINATOR')
  @Get()
  restricted(): void {}
}

describe('Política de acesso das rotas', () => {
  it('toda rota da aplicação declara @Public, @Roles ou @AnyRole', async () => {
    const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const routes = listAppRoutes(app);

    // Lista vazia passaria sem conferir nada: a rota de saúde prova que a leitura funciona.
    expect(routes.map(({ route }) => route)).toContain('GET /health');
    expect(describePolicyProblems(routes)).toEqual([]);
  });

  it('acusa a rota com política errada, dizendo qual é e o que declarar', async () => {
    const app = await Test.createTestingModule({ controllers: [ExampleController, PublicClassController] }).compile();

    expect(describePolicyProblems(listAppRoutes(app))).toEqual([
      expect.stringMatching(
        /^GET \/exemplos\/sem-politica \(ExampleController\.undeclared\): sem política de acesso: declare @Public\(\).*@Roles\(\.\.\.\).*@AnyRole\(\)/,
      ),
      expect.stringMatching(/^GET \/exemplos\/sem-papel \(ExampleController\.emptyRoles\): sem política de acesso/),
      expect.stringMatching(/^POST \/exemplos\/:id\/ambigua \(ExampleController\.ambiguous\): mais de uma política/),
      expect.stringMatching(/^GET \/publica \(PublicClassController\.restricted\): a classe é @Public\(\)/),
      expect.stringMatching(/^GET \/aberta \(PublicClassController\.restricted\): a classe é @Public\(\)/),
    ]);
  });

  it('em execução, a rota sem política responde 403 com mensagem genérica', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const app = await createHttpContractApp({
      controllers: [ExampleController],
      providers: [{ provide: APP_GUARD, useClass: RolesGuard }],
    });

    const response = await request(app.getHttpServer()).get('/exemplos/sem-politica').expect(403);

    expect(response.body).toEqual({ statusCode: 403, message: 'Acesso negado', error: 'Forbidden' });
    await app.close();
    jest.restoreAllMocks();
  });
});
