-- HR: departments, shifts, attendance, leave, payroll, commission rates, tasks, claims, surveys and
-- notifications. Only adds tables, one nullable column on "CrmEmployee" and two roles.

-- AlterTable
ALTER TABLE "CrmEmployee" ADD COLUMN     "userId" INTEGER;

-- CreateTable
CREATE TABLE "HrDepartment" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrDepartment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrDesignation" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrDesignation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrProfile" (
    "employee_id" INTEGER NOT NULL,
    "manager_id" INTEGER,
    "work_mode" TEXT NOT NULL DEFAULT 'OFFICE',
    "punch_radius_m" INTEGER,
    "avatar_file_id" TEXT,
    "bio" TEXT,
    "emergency_name" TEXT,
    "emergency_phone" TEXT,
    "private_box" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrProfile_pkey" PRIMARY KEY ("employee_id")
);

-- CreateTable
CREATE TABLE "HrBankChangeRequest" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "details_box" TEXT NOT NULL,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrBankChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrFile" (
    "id" TEXT NOT NULL,
    "employee_id" INTEGER,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "uploaded_by" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrDocument" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'GENERAL',
    "employee_id" INTEGER,
    "file_id" TEXT NOT NULL,
    "created_by" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrShift" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "start_time" TEXT NOT NULL,
    "end_time" TEXT NOT NULL,
    "working_days" JSONB NOT NULL DEFAULT '[1,2,3,4,5,6]',
    "grace_minutes" INTEGER NOT NULL DEFAULT 15,
    "break_minutes" INTEGER NOT NULL DEFAULT 60,
    "color" TEXT NOT NULL DEFAULT '#3BA38B',
    "branch_id" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrShift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrShiftAssignment" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "shift_id" INTEGER NOT NULL,
    "from_day" TEXT NOT NULL,
    "to_day" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrShiftAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrShiftRequest" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "shift_id" INTEGER NOT NULL,
    "from_day" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrShiftRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrGuideline" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'POLICY',
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'GENERAL',
    "content" TEXT NOT NULL,
    "branch_id" INTEGER,
    "effective_day" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrGuideline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrAttendance" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "branch_id" INTEGER,
    "day" TEXT NOT NULL,
    "check_in" TIMESTAMP(3),
    "check_out" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PRESENT',
    "is_late" BOOLEAN NOT NULL DEFAULT false,
    "is_remote" BOOLEAN NOT NULL DEFAULT false,
    "auto_closed" BOOLEAN NOT NULL DEFAULT false,
    "in_lat" DOUBLE PRECISION,
    "in_lng" DOUBLE PRECISION,
    "out_lat" DOUBLE PRECISION,
    "out_lng" DOUBLE PRECISION,
    "break_seconds" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "source" TEXT NOT NULL DEFAULT 'APP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrAttendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrBreak" (
    "id" SERIAL NOT NULL,
    "attendance_id" INTEGER NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'LUNCH',
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3),

    CONSTRAINT "HrBreak_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrAttendanceCorrection" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "requested_check_in" TIMESTAMP(3),
    "requested_check_out" TIMESTAMP(3),
    "requested_status" TEXT,
    "original" JSONB,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrAttendanceCorrection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrOvertime" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "attendance_id" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "scheduled_start" TEXT NOT NULL,
    "scheduled_end" TEXT NOT NULL,
    "before_minutes" INTEGER NOT NULL DEFAULT 0,
    "after_minutes" INTEGER NOT NULL DEFAULT 0,
    "total_minutes" INTEGER NOT NULL DEFAULT 0,
    "remarks" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrOvertime_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrLiveLocation" (
    "employee_id" INTEGER NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracy_m" DOUBLE PRECISION,
    "battery" INTEGER,
    "distance_m" DOUBLE PRECISION,
    "is_outside" BOOLEAN NOT NULL DEFAULT false,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrLiveLocation_pkey" PRIMARY KEY ("employee_id")
);

-- CreateTable
CREATE TABLE "HrLocationPoint" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "is_outside" BOOLEAN NOT NULL DEFAULT false,
    "at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrLocationPoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrHoliday" (
    "id" SERIAL NOT NULL,
    "day" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'MANDATORY',
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrHoliday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrLeaveBalance" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "total" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "used" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrLeaveBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrLeaveRequest" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "from_day" TEXT NOT NULL,
    "to_day" TEXT NOT NULL,
    "half_day" BOOLEAN NOT NULL DEFAULT false,
    "days" DOUBLE PRECISION NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrLeaveRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrRemoteWorkRequest" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "from_day" TEXT NOT NULL,
    "to_day" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrRemoteWorkRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTask" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "project" TEXT,
    "employee_id" INTEGER NOT NULL,
    "assigned_by_id" INTEGER,
    "assigned_by_name" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" TEXT NOT NULL DEFAULT 'TODO',
    "due_day" TEXT,
    "requires_photo" BOOLEAN NOT NULL DEFAULT false,
    "photo_file_id" TEXT,
    "completed_at" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrTaskUpdate" (
    "id" SERIAL NOT NULL,
    "task_id" INTEGER NOT NULL,
    "actor_id" INTEGER,
    "actor_name" TEXT NOT NULL,
    "old_status" TEXT,
    "new_status" TEXT,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrTaskUpdate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrSalaryStructure" (
    "employee_id" INTEGER NOT NULL,
    "basic" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "hra" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "medical" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "travel" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "special" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "incentive" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "bonus" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "pf_enabled" BOOLEAN NOT NULL DEFAULT false,
    "pf_rate" DOUBLE PRECISION NOT NULL DEFAULT 12,
    "esic_enabled" BOOLEAN NOT NULL DEFAULT false,
    "esic_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.75,
    "professional_tax" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "tds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "overtime_rate" DOUBLE PRECISION,
    "overtime_multiplier" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "advance_limit" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrSalaryStructure_pkey" PRIMARY KEY ("employee_id")
);

-- CreateTable
CREATE TABLE "HrDeductionPolicy" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "deduction_type" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "free_count" INTEGER NOT NULL DEFAULT 0,
    "max_amount" DOUBLE PRECISION,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrDeductionPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrPayslip" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "gross" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "deductions" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "net" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "commission" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "take_home" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "paid_by" TEXT,
    "paid_at" TIMESTAMP(3),
    "payment_ref" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrPayslip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrExpense" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "category" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "day" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "receipt_file_id" TEXT,
    "submission_key" TEXT,
    "payslip_id" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrExpense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrAdvance" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "months" INTEGER NOT NULL,
    "monthly_emi" DOUBLE PRECISION NOT NULL,
    "paid_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrAdvance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrAdvanceRepayment" (
    "id" SERIAL NOT NULL,
    "advance_id" INTEGER NOT NULL,
    "payslip_id" INTEGER,
    "amount" DOUBLE PRECISION NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'PAYROLL',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrAdvanceRepayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrRkdRequest" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "product_name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "commission_amount" DOUBLE PRECISION NOT NULL,
    "sale_reference" TEXT,
    "particulars" TEXT NOT NULL,
    "salary_month" INTEGER,
    "salary_year" INTEGER,
    "submission_key" TEXT,
    "payslip_id" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrRkdRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrCommissionRate" (
    "id" SERIAL NOT NULL,
    "sub_category_id" INTEGER NOT NULL,
    "branch_id" INTEGER,
    "type" TEXT NOT NULL DEFAULT 'PERCENT',
    "rate" DOUBLE PRECISION NOT NULL,
    "from_day" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrCommissionRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrCommissionTarget" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "target_amount" DOUBLE PRECISION NOT NULL,
    "bonus_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrCommissionTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrFeatureAccess" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "feature" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "from_day" TEXT,
    "to_day" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrFeatureAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrAccessRequest" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "feature" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "from_day" TEXT NOT NULL,
    "to_day" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" INTEGER,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrAccessRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrCampaign" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'ANNOUNCEMENT',
    "audience" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "scheduled_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "recipient_count" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrNotification" (
    "id" SERIAL NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "campaign_id" INTEGER,
    "category" TEXT NOT NULL DEFAULT 'GENERAL',
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "target_type" TEXT,
    "target_id" INTEGER,
    "read_at" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrSurvey" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "token" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "expires_day" TEXT,
    "created_by" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrSurvey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrSurveySubmission" (
    "id" SERIAL NOT NULL,
    "survey_id" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "organization" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "internal_notes" TEXT,
    "history" JSONB NOT NULL DEFAULT '[]',
    "submission_key" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrSurveySubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HrDepartment_name_key" ON "HrDepartment"("name");

-- CreateIndex
CREATE UNIQUE INDEX "HrDesignation_name_key" ON "HrDesignation"("name");

-- CreateIndex
CREATE INDEX "HrProfile_manager_id_idx" ON "HrProfile"("manager_id");

-- CreateIndex
CREATE INDEX "HrBankChangeRequest_employee_id_idx" ON "HrBankChangeRequest"("employee_id");

-- CreateIndex
CREATE INDEX "HrBankChangeRequest_status_createdAt_idx" ON "HrBankChangeRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HrFile_employee_id_idx" ON "HrFile"("employee_id");

-- CreateIndex
CREATE INDEX "HrDocument_employee_id_idx" ON "HrDocument"("employee_id");

-- CreateIndex
CREATE INDEX "HrShiftAssignment_employee_id_from_day_idx" ON "HrShiftAssignment"("employee_id", "from_day");

-- CreateIndex
CREATE INDEX "HrShiftAssignment_shift_id_idx" ON "HrShiftAssignment"("shift_id");

-- CreateIndex
CREATE INDEX "HrShiftRequest_employee_id_idx" ON "HrShiftRequest"("employee_id");

-- CreateIndex
CREATE INDEX "HrShiftRequest_status_createdAt_idx" ON "HrShiftRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HrGuideline_kind_active_idx" ON "HrGuideline"("kind", "active");

-- CreateIndex
CREATE INDEX "HrAttendance_day_branch_id_idx" ON "HrAttendance"("day", "branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "HrAttendance_employee_id_day_key" ON "HrAttendance"("employee_id", "day");

-- CreateIndex
CREATE INDEX "HrBreak_attendance_id_idx" ON "HrBreak"("attendance_id");

-- CreateIndex
CREATE INDEX "HrAttendanceCorrection_employee_id_day_idx" ON "HrAttendanceCorrection"("employee_id", "day");

-- CreateIndex
CREATE INDEX "HrAttendanceCorrection_status_createdAt_idx" ON "HrAttendanceCorrection"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "HrOvertime_attendance_id_key" ON "HrOvertime"("attendance_id");

-- CreateIndex
CREATE INDEX "HrOvertime_employee_id_day_idx" ON "HrOvertime"("employee_id", "day");

-- CreateIndex
CREATE INDEX "HrOvertime_status_day_idx" ON "HrOvertime"("status", "day");

-- CreateIndex
CREATE INDEX "HrLocationPoint_employee_id_day_at_idx" ON "HrLocationPoint"("employee_id", "day", "at");

-- CreateIndex
CREATE UNIQUE INDEX "HrHoliday_day_name_key" ON "HrHoliday"("day", "name");

-- CreateIndex
CREATE UNIQUE INDEX "HrLeaveBalance_employee_id_year_type_key" ON "HrLeaveBalance"("employee_id", "year", "type");

-- CreateIndex
CREATE INDEX "HrLeaveRequest_employee_id_from_day_idx" ON "HrLeaveRequest"("employee_id", "from_day");

-- CreateIndex
CREATE INDEX "HrLeaveRequest_status_createdAt_idx" ON "HrLeaveRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HrRemoteWorkRequest_employee_id_from_day_idx" ON "HrRemoteWorkRequest"("employee_id", "from_day");

-- CreateIndex
CREATE INDEX "HrRemoteWorkRequest_status_createdAt_idx" ON "HrRemoteWorkRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HrTask_employee_id_status_idx" ON "HrTask"("employee_id", "status");

-- CreateIndex
CREATE INDEX "HrTask_status_due_day_idx" ON "HrTask"("status", "due_day");

-- CreateIndex
CREATE INDEX "HrTaskUpdate_task_id_createdAt_idx" ON "HrTaskUpdate"("task_id", "createdAt");

-- CreateIndex
CREATE INDEX "HrPayslip_year_month_status_idx" ON "HrPayslip"("year", "month", "status");

-- CreateIndex
CREATE UNIQUE INDEX "HrPayslip_employee_id_year_month_key" ON "HrPayslip"("employee_id", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "HrExpense_submission_key_key" ON "HrExpense"("submission_key");

-- CreateIndex
CREATE INDEX "HrExpense_employee_id_day_idx" ON "HrExpense"("employee_id", "day");

-- CreateIndex
CREATE INDEX "HrExpense_status_createdAt_idx" ON "HrExpense"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HrAdvance_employee_id_status_idx" ON "HrAdvance"("employee_id", "status");

-- CreateIndex
CREATE INDEX "HrAdvance_status_createdAt_idx" ON "HrAdvance"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "HrAdvanceRepayment_advance_id_payslip_id_key" ON "HrAdvanceRepayment"("advance_id", "payslip_id");

-- CreateIndex
CREATE UNIQUE INDEX "HrRkdRequest_submission_key_key" ON "HrRkdRequest"("submission_key");

-- CreateIndex
CREATE INDEX "HrRkdRequest_employee_id_salary_year_salary_month_idx" ON "HrRkdRequest"("employee_id", "salary_year", "salary_month");

-- CreateIndex
CREATE INDEX "HrRkdRequest_status_createdAt_idx" ON "HrRkdRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HrCommissionRate_sub_category_id_from_day_idx" ON "HrCommissionRate"("sub_category_id", "from_day");

-- CreateIndex
CREATE UNIQUE INDEX "HrCommissionTarget_employee_id_year_month_key" ON "HrCommissionTarget"("employee_id", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "HrFeatureAccess_employee_id_feature_key" ON "HrFeatureAccess"("employee_id", "feature");

-- CreateIndex
CREATE INDEX "HrAccessRequest_employee_id_idx" ON "HrAccessRequest"("employee_id");

-- CreateIndex
CREATE INDEX "HrAccessRequest_status_createdAt_idx" ON "HrAccessRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HrCampaign_status_scheduled_at_idx" ON "HrCampaign"("status", "scheduled_at");

-- CreateIndex
CREATE INDEX "HrNotification_employee_id_read_at_id_idx" ON "HrNotification"("employee_id", "read_at", "id" DESC);

-- CreateIndex
CREATE INDEX "HrNotification_campaign_id_idx" ON "HrNotification"("campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "HrSurvey_token_key" ON "HrSurvey"("token");

-- CreateIndex
CREATE UNIQUE INDEX "HrSurveySubmission_code_key" ON "HrSurveySubmission"("code");

-- CreateIndex
CREATE UNIQUE INDEX "HrSurveySubmission_submission_key_key" ON "HrSurveySubmission"("submission_key");

-- CreateIndex
CREATE INDEX "HrSurveySubmission_survey_id_createdAt_idx" ON "HrSurveySubmission"("survey_id", "createdAt");

-- CreateIndex
CREATE INDEX "HrSurveySubmission_status_idx" ON "HrSurveySubmission"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CrmEmployee_userId_key" ON "CrmEmployee"("userId");

-- AddForeignKey
ALTER TABLE "CrmEmployee" ADD CONSTRAINT "CrmEmployee_userId_fkey" FOREIGN KEY ("userId") REFERENCES "CrmUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrProfile" ADD CONSTRAINT "HrProfile_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBankChangeRequest" ADD CONSTRAINT "HrBankChangeRequest_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrDocument" ADD CONSTRAINT "HrDocument_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrShiftAssignment" ADD CONSTRAINT "HrShiftAssignment_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrShiftAssignment" ADD CONSTRAINT "HrShiftAssignment_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "HrShift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrShiftRequest" ADD CONSTRAINT "HrShiftRequest_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrShiftRequest" ADD CONSTRAINT "HrShiftRequest_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "HrShift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAttendance" ADD CONSTRAINT "HrAttendance_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrBreak" ADD CONSTRAINT "HrBreak_attendance_id_fkey" FOREIGN KEY ("attendance_id") REFERENCES "HrAttendance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAttendanceCorrection" ADD CONSTRAINT "HrAttendanceCorrection_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOvertime" ADD CONSTRAINT "HrOvertime_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrOvertime" ADD CONSTRAINT "HrOvertime_attendance_id_fkey" FOREIGN KEY ("attendance_id") REFERENCES "HrAttendance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLiveLocation" ADD CONSTRAINT "HrLiveLocation_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveBalance" ADD CONSTRAINT "HrLeaveBalance_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrLeaveRequest" ADD CONSTRAINT "HrLeaveRequest_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrRemoteWorkRequest" ADD CONSTRAINT "HrRemoteWorkRequest_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTask" ADD CONSTRAINT "HrTask_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrTaskUpdate" ADD CONSTRAINT "HrTaskUpdate_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "HrTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrSalaryStructure" ADD CONSTRAINT "HrSalaryStructure_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrPayslip" ADD CONSTRAINT "HrPayslip_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrExpense" ADD CONSTRAINT "HrExpense_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrExpense" ADD CONSTRAINT "HrExpense_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "HrPayslip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAdvance" ADD CONSTRAINT "HrAdvance_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAdvanceRepayment" ADD CONSTRAINT "HrAdvanceRepayment_advance_id_fkey" FOREIGN KEY ("advance_id") REFERENCES "HrAdvance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAdvanceRepayment" ADD CONSTRAINT "HrAdvanceRepayment_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "HrPayslip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrRkdRequest" ADD CONSTRAINT "HrRkdRequest_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrRkdRequest" ADD CONSTRAINT "HrRkdRequest_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "HrPayslip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrCommissionTarget" ADD CONSTRAINT "HrCommissionTarget_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrFeatureAccess" ADD CONSTRAINT "HrFeatureAccess_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrAccessRequest" ADD CONSTRAINT "HrAccessRequest_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrNotification" ADD CONSTRAINT "HrNotification_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "CrmEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrNotification" ADD CONSTRAINT "HrNotification_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "HrCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrSurveySubmission" ADD CONSTRAINT "HrSurveySubmission_survey_id_fkey" FOREIGN KEY ("survey_id") REFERENCES "HrSurvey"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Commission is read from the bills, and each person asks for their own bills by period.
CREATE INDEX IF NOT EXISTS "idx_crm_invoice_salesman_date" ON "CrmInvoice"(salesman_id, invoice_date);

-- One open request per person and day.
CREATE UNIQUE INDEX "HrAttendanceCorrection_open_key" ON "HrAttendanceCorrection"(employee_id, day) WHERE status = 'PENDING';
CREATE UNIQUE INDEX "HrRkdRequest_sale_key" ON "HrRkdRequest"(employee_id, sale_reference) WHERE sale_reference IS NOT NULL AND status NOT IN ('REJECTED', 'CANCELLED');
CREATE UNIQUE INDEX "HrBreak_open_key" ON "HrBreak"(attendance_id) WHERE end_at IS NULL;

-- Employees sign in with a role that has no rights in the CRM: they only reach their own HR pages.
INSERT INTO "CrmRole" (name, permissions, "updatedAt") VALUES
  ('Employee', '{}'::jsonb, now()),
  ('HR Manager', '{
    "hr_staff":      {"canView": true, "canCreate": true, "canEdit": true, "canDelete": true},
    "hr_attendance": {"canView": true, "canCreate": true, "canEdit": true, "canDelete": true},
    "hr_leave":      {"canView": true, "canCreate": true, "canEdit": true, "canDelete": true},
    "hr_payroll":    {"canView": true, "canCreate": true, "canEdit": true, "canDelete": true},
    "hr_commission": {"canView": true, "canCreate": true, "canEdit": true, "canDelete": true},
    "hr_tasks":      {"canView": true, "canCreate": true, "canEdit": true, "canDelete": true},
    "hr_engagement": {"canView": true, "canCreate": true, "canEdit": true, "canDelete": true},
    "hr_settings":   {"canView": true, "canCreate": true, "canEdit": true, "canDelete": true}
  }'::jsonb, now())
ON CONFLICT (name) DO NOTHING;
