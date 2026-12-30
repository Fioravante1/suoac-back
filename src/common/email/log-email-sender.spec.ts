import { Logger } from '@nestjs/common';
import { LogEmailSender } from './log-email-sender';

describe('LogEmailSender', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('deve registrar o assunto e o corpo, sem o destinatário', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);

    await new LogEmailSender().send({ to: 'ana@example.com', subject: 'Assunto', html: '<p>corpo</p>', text: 'corpo' });

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('subject="Assunto"'));
    expect(debugSpy).toHaveBeenCalledWith('corpo');
    expect(JSON.stringify([...logSpy.mock.calls, ...debugSpy.mock.calls])).not.toContain('ana@example.com');
  });
});
