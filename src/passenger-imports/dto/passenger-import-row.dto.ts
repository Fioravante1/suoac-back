import { IsInt, IsString, Min } from 'class-validator';

/**
 * Linha da planilha. O formato de `name` e `rg` não é conferido aqui: quem classifica cada linha é o
 * service, para a tela mostrar todos os problemas de uma vez em vez de um `400`.
 */
export class PassengerImportRowDto {
  /** Número da linha na planilha, devolvido na resposta para a tela localizá-la. */
  @IsInt()
  @Min(1)
  line!: number;

  @IsString()
  name!: string;

  @IsString()
  rg!: string;
}
