export interface TeamMemberResponse {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  createdAt: Date;
}

export interface PendingAssistantInvitationResponse {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface CongregationTeamResponse {
  congregation: {
    id: string;
    name: string;
    code: string;
  };
  coordinator: TeamMemberResponse | null;
  assistant: TeamMemberResponse | null;
  pendingInvitation: PendingAssistantInvitationResponse | null;
}
