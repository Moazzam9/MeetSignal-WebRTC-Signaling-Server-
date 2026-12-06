import { SetMetadata } from '@nestjs/common';
import { ALLOW_GUEST_INVITE_KEY, IS_PUBLIC_KEY } from '../auth.constants';

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const AllowGuestInvite = () => SetMetadata(ALLOW_GUEST_INVITE_KEY, true);
