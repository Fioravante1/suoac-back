export interface PassengerWithoutSeatResponse {
  eventPassengerId: string;
  name: string;
  congregation: { id: string; name: string };
  /** Data e hora da inscrição, que define a ordem da fila por poltrona. */
  registeredAt: Date;
}
