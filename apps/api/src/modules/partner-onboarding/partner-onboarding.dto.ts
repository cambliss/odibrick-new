import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export const PARTNER_ONBOARDING_ROLES = ['AGENT', 'BUILDER'] as const;
export type PartnerOnboardingRole = (typeof PARTNER_ONBOARDING_ROLES)[number];

export const ALLOWED_OPERATING_CITIES = ['Bengaluru', 'Bhubaneswar'] as const;
export const ALLOWED_LISTING_CATEGORIES = ['Rent', 'Sale', 'PG / Co-living'] as const;
export const ALLOWED_RERA_STATUSES = [
  'Registered',
  'Pending',
  'Not applicable / not registered',
] as const;

export const ALLOWED_ENTITY_TYPES = [
  'Individual',
  'Sole proprietorship',
  'Partnership',
  'LLP',
  'Private limited company',
  'Public limited company',
  'Other',
] as const;

export const ALLOWED_ID_TYPES = [
  'Passport',
  'Driving licence',
  'Voter ID',
  'Masked Aadhaar (voluntary)',
  'Other acceptable government ID',
] as const;

export class UnlockInternalTesterDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(256)
  accessCode!: string;
}

export class CreateApplicationSessionDto {
  @IsIn(PARTNER_ONBOARDING_ROLES)
  roleTrack!: PartnerOnboardingRole;
}

export class VerifyMobileOtpDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  mobile!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(8192)
  firebaseIdToken!: string;

  @IsBoolean()
  firebaseConsentAccepted!: boolean;
}

export class SendEmailOtpDto {
  @IsEmail()
  @MaxLength(150)
  email!: string;
}

export class VerifyEmailOtpDto {
  @IsEmail()
  @MaxLength(150)
  email!: string;

  @IsString()
  @Matches(/^\d{6}$/, { message: 'Enter a valid 6-digit verification code.' })
  code!: string;
}

export class SubmitPartnerApplicationDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  fullName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  designation?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  mobile!: string;

  @IsEmail()
  @MaxLength(150)
  email!: string;

  @IsString()
  @MinLength(5)
  @MaxLength(500)
  contactAddress!: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  businessName?: string;

  @IsIn(ALLOWED_ENTITY_TYPES)
  entity!: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  registration?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  pan?: string;

  @IsOptional()
  @IsString()
  @MaxLength(15)
  gst?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  office?: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  website?: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsIn(ALLOWED_OPERATING_CITIES, { each: true })
  cities!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  localities?: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsIn(ALLOWED_LISTING_CATEGORIES, { each: true })
  categories!: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  experience?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  listings?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @IsIn(ALLOWED_RERA_STATUSES)
  reraStatus!: 'Registered' | 'Pending' | 'Not applicable / not registered';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  reraNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  reraState?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  reraExpiry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  extraRera?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reraExplanation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  project?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  authority?: string;

  @IsIn(ALLOWED_ID_TYPES)
  idType!: string;

  @IsBoolean()
  declare!: boolean;

  @IsBoolean()
  consent!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  consentVersion?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  signName!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date must be in YYYY-MM-DD format.' })
  signDate!: string;
}
