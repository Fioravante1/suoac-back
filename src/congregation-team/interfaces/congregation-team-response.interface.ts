export interface TeamMemberResponse {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  createdAt: Date;
}

/** Sem contato: o assistente também lê esta lista. */
export interface TeamMemberSummaryResponse {
  id: string;
  name: string;
  role: 'CONGREGATION_COORDINATOR' | 'CONGREGATION_ASSISTANT';
}

export interface CongregationTeamMembersResponse {
  members: TeamMemberSummaryResponse[];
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
