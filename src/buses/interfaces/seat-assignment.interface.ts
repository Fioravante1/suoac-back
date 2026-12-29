/** Poltrona entregue a uma inscrição num dia. */
export interface SeatAssignment {
  eventPassengerDayId: string;
  eventPassengerId: string;
  eventDayId: string;
  busId: string;
  seatNumber: number;
}
