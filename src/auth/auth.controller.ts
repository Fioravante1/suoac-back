import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ApiErrors } from '../common/openapi/api-errors.decorator';
import { AuthService } from './auth.service';
import { CircuitSignupService } from './circuit-signup.service';
import { AllowWhilePasswordChange } from './decorators/allow-while-password-change.decorator';
import { AnyRole } from './decorators/any-role.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ConfirmCircuitSignupDto } from './dto/confirm-circuit-signup.dto';
import { CreateCircuitSignupDto } from './dto/create-circuit-signup.dto';
import { LoginDto } from './dto/login.dto';
import { PasswordResetVerificationDto } from './dto/password-reset-verification.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RequestPasswordResetDto } from './dto/request-password-reset.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import {
  AuthResponse,
  ChangePasswordResponse,
  PasswordChangeContextResponse,
} from './interfaces/auth-response.interface';
import { PasswordResetService } from './password-reset.service';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordResetService: PasswordResetService,
    private readonly circuitSignupService: CircuitSignupService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiErrors({
    401: 'Credenciais inválidas; mesma resposta exista ou não a conta.',
    429:
      'Erros seguidos para o e-mail: `code` LOGIN_THROTTLED, com `retryAfterSeconds` e o cabeçalho `Retry-After`. ' +
      'Igual para e-mail com e sem conta. O limite por IP também responde 429, sem `code`.',
  })
  async login(@Body() dto: LoginDto): Promise<AuthResponse> {
    return this.authService.login(dto);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiErrors({
    401: 'Token de renovação inválido, vencido ou já usado.',
  })
  async refresh(@Body() dto: RefreshTokenDto): Promise<AuthResponse> {
    return this.authService.refreshTokens(dto);
  }

  @AllowWhilePasswordChange()
  @Post('logout')
  @AnyRole()
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@CurrentUser('sub') userId: string, @CurrentUser('sid') sessionId?: string): Promise<void> {
    return this.authService.logout(userId, sessionId);
  }

  @AllowWhilePasswordChange()
  @Post('change-password')
  @AnyRole()
  @HttpCode(HttpStatus.OK)
  @ApiErrors({
    401: 'Senha atual incorreta: `code` INVALID_CURRENT_PASSWORD, com `remainingAttempts`.',
    422: 'A nova senha é igual à atual.',
    429: 'Erros demais de senha atual: `code` PASSWORD_CHANGE_LOCKED, com `lockedUntil` e `retryAfterSeconds`.',
  })
  async changePassword(
    @CurrentUser('sub') userId: string,
    @Body() dto: ChangePasswordDto,
    @CurrentUser('extended') extended?: boolean,
    @CurrentUser('sid') sessionId?: string,
  ): Promise<ChangePasswordResponse> {
    return this.authService.changePassword(userId, dto, extended === true, sessionId);
  }

  /**
   * Alimenta a tela de troca voluntária: última alteração, outros dispositivos
   * conectados e tentativas restantes antes do bloqueio.
   */
  @Get('password-change-context')
  @AnyRole()
  async getPasswordChangeContext(
    @CurrentUser('sub') userId: string,
    @CurrentUser('sid') sessionId?: string,
  ): Promise<PasswordChangeContextResponse> {
    return this.authService.getPasswordChangeContext(userId, sessionId);
  }

  /**
   * Responde sempre `204`, exista ou não a conta: status, corpo e tempo de
   * resposta iguais impedem usar o endpoint para descobrir e-mails cadastrados.
   */
  @Public()
  @Post('password-reset-requests')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrors({
    429: 'Pedidos demais para o e-mail.',
  })
  async requestPasswordReset(@Body() dto: RequestPasswordResetDto): Promise<void> {
    return this.passwordResetService.requestReset(dto);
  }

  /** Estado do token sem consumi-lo: `204` válido, `400`/`409`/`410` nos demais. */
  @Public()
  @Post('password-reset-verifications')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrors({
    400: 'Token de recuperação inválido.',
    409: 'Token já usado.',
    410: 'Token expirado.',
  })
  async verifyPasswordResetToken(@Body() dto: PasswordResetVerificationDto): Promise<void> {
    return this.passwordResetService.verifyToken(dto);
  }

  @Public()
  @Post('password-resets')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiErrors({
    400: 'Token de recuperação inválido. Ou senha fora da regra, com `fields`.',
    409: 'Token já usado.',
    410: 'Token expirado.',
  })
  async resetPassword(@Body() dto: ResetPasswordDto): Promise<void> {
    return this.passwordResetService.resetPassword(dto);
  }

  /**
   * Guarda o rascunho do autocadastro e envia o código de confirmação. Responde
   * `202`, e não `201`: nada foi criado ainda — circuito, congregações e
   * coordenador nascem só na confirmação.
   *
   * Chamar de novo com o mesmo payload é o "reenviar" da tela.
   */
  @Public()
  @Post('circuit-signups')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiErrors({
    409: 'Dados já cadastrados: `fields` traz todos os campos em conflito.',
    422: 'Código de congregação repetido na lista, com `field`.',
    429: 'Pedidos demais para o e-mail.',
  })
  async requestCircuitSignup(@Body() dto: CreateCircuitSignupDto): Promise<void> {
    return this.circuitSignupService.requestSignup(dto);
  }

  /** Consolida o cadastro e devolve sessão autenticada para a tela de sucesso. */
  @Public()
  @Post('circuit-signups/confirmations')
  @HttpCode(HttpStatus.CREATED)
  @ApiErrors({
    400: 'Código de confirmação inválido.',
    409: 'Cadastro já confirmado, ou dados cadastrados nesse meio-tempo, com `field`.',
    410: 'Código expirado ou com tentativas esgotadas.',
  })
  async confirmCircuitSignup(@Body() dto: ConfirmCircuitSignupDto): Promise<AuthResponse> {
    return this.circuitSignupService.confirmSignup(dto);
  }
}
