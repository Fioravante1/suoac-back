import {
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { INVITATION_ERROR_CODE } from './invitations.constants';
import type { ExpiredInvitationDetails } from './interfaces/expired-invitation-details.interface';
import type { ClosedInvitationState } from './interfaces/invitation-state.type';

/**
 * Exceções do convite. Cada uma leva `code` no corpo, repassado pelo
 * `AllExceptionsFilter`, para o front tratar cada estado sem ler a mensagem.
 * O expirado leva também `invitation`, com o contexto que a tela mostra.
 */

export function invitationNotFound(): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    message: 'Convite não encontrado',
    error: 'Not Found',
    code: INVITATION_ERROR_CODE.NOT_FOUND,
  });
}

export function invitationExpired(details: ExpiredInvitationDetails): GoneException {
  return new GoneException({
    statusCode: 410,
    message: 'Este convite expirou. Peça um novo convite a quem convidou você.',
    error: 'Gone',
    code: INVITATION_ERROR_CODE.EXPIRED,
    invitation: details,
  });
}

export function invitationUsed(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    message: 'Este convite já foi utilizado. Entre no sistema com o seu e-mail e a sua senha.',
    error: 'Conflict',
    code: INVITATION_ERROR_CODE.USED,
  });
}

export function invitationRevoked(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    message: 'Este convite foi cancelado. Peça um novo convite a quem convidou você.',
    error: 'Forbidden',
    code: INVITATION_ERROR_CODE.REVOKED,
  });
}

export function invitationDeclined(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    message: 'Este convite foi recusado. Se foi engano, peça um novo convite a quem convidou você.',
    error: 'Conflict',
    code: INVITATION_ERROR_CODE.DECLINED,
  });
}

export function invitationNotExpired(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    message: 'Este convite ainda é válido. Use o link que você recebeu.',
    error: 'Conflict',
    code: INVITATION_ERROR_CODE.NOT_EXPIRED,
  });
}

export function invitationEmailAlreadyRegistered(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    message: 'Já existe uma conta com este e-mail. Entre no sistema com a sua senha.',
    error: 'Conflict',
    code: INVITATION_ERROR_CODE.EMAIL_ALREADY_REGISTERED,
  });
}

export function invitationExistingAccountPasswordInvalid(): UnauthorizedException {
  return new UnauthorizedException({
    statusCode: 401,
    message: 'Para vincular sua conta a esta congregação, informe a senha atual da sua conta.',
    error: 'Unauthorized',
    code: INVITATION_ERROR_CODE.EXISTING_ACCOUNT_PASSWORD_INVALID,
  });
}

/**
 * Exceção correspondente a um estado definitivo em que o convite não pode mais
 * ser aceito. O expirado fica de fora porque carrega contexto: ver
 * `invitationExpired`.
 */
export function exceptionForState(state: ClosedInvitationState): Error {
  if (state === 'USED') {
    return invitationUsed();
  }

  if (state === 'DECLINED') {
    return invitationDeclined();
  }

  return invitationRevoked();
}
