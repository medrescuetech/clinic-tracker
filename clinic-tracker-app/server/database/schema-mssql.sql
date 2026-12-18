-- ============================================================
-- AOD Tracker — SQL Server / Azure SQL Schema
-- Compatible with: SQL Server 2019+, SQL Server Express 2019+, Azure SQL
--
-- Usage:
--   Run this script in SQL Server Management Studio (SSMS) or
--   Azure Data Studio against your target database BEFORE starting
--   the application for the first time with DB_TYPE=mssql.
--
--   sqlcmd -S localhost\SQLEXPRESS -d AODTracker -i schema-mssql.sql
--
-- Notes:
--   * Date/time columns intentionally remain NVARCHAR to preserve the
--     app's existing SQLite text-date semantics ('YYYY-MM-DD', 'HH:MM').
--   * BIT columns map directly from the app's 0/1 INTEGER flags.
--   * This script creates the current post-migration schema; it does not
--     migrate an existing SQL Server database that used an older script.
-- ============================================================

-- ── Lookup / Reference Tables ────────────────────────────────────────────────

IF OBJECT_ID('Sex', 'U') IS NULL
CREATE TABLE Sex (
  SexID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(50) NOT NULL CONSTRAINT UQ_Sex_Name UNIQUE
);
GO

IF OBJECT_ID('WorkerType', 'U') IS NULL
CREATE TABLE WorkerType (
  WorkerTypeID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(100) NOT NULL CONSTRAINT UQ_WorkerType_Name UNIQUE,
  Description NVARCHAR(MAX) NULL
);
GO

IF OBJECT_ID('TestType', 'U') IS NULL
CREATE TABLE TestType (
  TestTypeID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(150) NOT NULL CONSTRAINT UQ_TestType_Name UNIQUE,
  Code NVARCHAR(20) NOT NULL CONSTRAINT UQ_TestType_Code UNIQUE,
  Description NVARCHAR(MAX) NULL,
  IsActive BIT NULL DEFAULT 1
);
GO

IF OBJECT_ID('ResultClassification', 'U') IS NULL
CREATE TABLE ResultClassification (
  ClassificationID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(100) NOT NULL CONSTRAINT UQ_ResultClassification_Name UNIQUE,
  Code NVARCHAR(20) NOT NULL CONSTRAINT UQ_ResultClassification_Code UNIQUE
);
GO

IF OBJECT_ID('Role', 'U') IS NULL
CREATE TABLE Role (
  RoleID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(100) NOT NULL CONSTRAINT UQ_Role_Name UNIQUE,
  Description NVARCHAR(MAX) NULL,
  Permissions NVARCHAR(MAX) NULL
);
GO

-- ── Core Entities ─────────────────────────────────────────────────────────────

IF OBJECT_ID('Employer', 'U') IS NULL
CREATE TABLE Employer (
  EmployerID INT IDENTITY(1,1) PRIMARY KEY,
  CompanyName NVARCHAR(200) NOT NULL,
  Category NVARCHAR(50) NULL DEFAULT 'Contractor',
  ContactName NVARCHAR(200) NULL,
  ContactEmail NVARCHAR(255) NULL,
  ContactPhone NVARCHAR(50) NULL,
  Address NVARCHAR(MAX) NULL,
  IsActive BIT NULL DEFAULT 1,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  AlsoKnownAs NVARCHAR(MAX) NULL,
  FullLegalName NVARCHAR(200) NULL,
  MergedIntoEmployerID INT NULL
);
GO

IF OBJECT_ID('Person', 'U') IS NULL
CREATE TABLE Person (
  PersonID INT IDENTITY(1,1) PRIMARY KEY,
  FullName NVARCHAR(200) NOT NULL,
  DateOfBirth NVARCHAR(30) NULL,
  SexID INT NULL REFERENCES Sex(SexID),
  EmployerID INT NULL REFERENCES Employer(EmployerID),
  WorkerTypeID INT NULL REFERENCES WorkerType(WorkerTypeID),
  BadgeNumber NVARCHAR(100) NULL,
  EmployeeNumber NVARCHAR(100) NULL,
  Department NVARCHAR(200) NULL,
  Position NVARCHAR(200) NULL,
  Email NVARCHAR(255) NULL,
  Phone NVARCHAR(50) NULL,
  IsActive BIT NULL DEFAULT 1,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

IF OBJECT_ID('Clinician', 'U') IS NULL
CREATE TABLE Clinician (
  ClinicianID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(200) NOT NULL,
  EmployeeNumber NVARCHAR(100) NULL,
  Credentials NVARCHAR(255) NULL,
  Email NVARCHAR(255) NULL,
  IsActive BIT NULL DEFAULT 1,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

IF OBJECT_ID('[User]', 'U') IS NULL
CREATE TABLE [User] (
  UserID INT IDENTITY(1,1) PRIMARY KEY,
  Username NVARCHAR(100) NOT NULL CONSTRAINT UQ_User_Username UNIQUE,
  PasswordHash NVARCHAR(255) NOT NULL,
  FullName NVARCHAR(200) NOT NULL,
  Email NVARCHAR(255) NULL,
  RoleID INT NULL REFERENCES Role(RoleID),
  ClinicianID INT NULL REFERENCES Clinician(ClinicianID),
  IsActive BIT NULL DEFAULT 1,
  LastLogin NVARCHAR(30) NULL,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  FirstName NVARCHAR(100) NULL,
  LastName NVARCHAR(100) NULL,
  UniqueID NVARCHAR(100) NULL,
  IsClinician BIT NULL DEFAULT 0,
  Credentials NVARCHAR(255) NULL,
  DisplayName NVARCHAR(200) NULL
);
GO

IF OBJECT_ID('EmployerAlias', 'U') IS NULL
CREATE TABLE EmployerAlias (
  AliasID INT IDENTITY(1,1) PRIMARY KEY,
  EmployerID INT NOT NULL REFERENCES Employer(EmployerID) ON DELETE CASCADE,
  AliasName NVARCHAR(200) NOT NULL,
  IsActive BIT NULL DEFAULT 1,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  CONSTRAINT UQ_EmployerAlias_Employer_Alias UNIQUE (EmployerID, AliasName)
);
GO

-- ── AOD Testing ───────────────────────────────────────────────────────────────

IF OBJECT_ID('AODTest', 'U') IS NULL
CREATE TABLE AODTest (
  TestID INT IDENTITY(1,1) PRIMARY KEY,
  TestNumber NVARCHAR(100) NOT NULL CONSTRAINT UQ_AODTest_TestNumber UNIQUE,
  TestDate NVARCHAR(30) NOT NULL,
  TestTime NVARCHAR(20) NULL,
  PersonID INT NOT NULL REFERENCES Person(PersonID),
  TestTypeID INT NOT NULL REFERENCES TestType(TestTypeID),
  ClinicianID INT NULL REFERENCES Clinician(ClinicianID),
  OralUndertaken BIT NULL DEFAULT 0,
  OralResult NVARCHAR(50) NULL,
  OralDeviceID NVARCHAR(100) NULL,
  BACUndertaken BIT NULL DEFAULT 0,
  BACInitialValue FLOAT NULL,
  BACInitialTime NVARCHAR(20) NULL,
  BACFinalValue FLOAT NULL,
  BACFinalTime NVARCHAR(20) NULL,
  BACResult NVARCHAR(50) NULL,
  BACDeviceID NVARCHAR(100) NULL,
  UrineUndertaken BIT NULL DEFAULT 0,
  UrineResult NVARCHAR(50) NULL,
  UrineSampleID NVARCHAR(100) NULL,
  RFT BIT NULL DEFAULT 0,
  SampleSentToLab BIT NULL DEFAULT 0,
  LabSentDate NVARCHAR(30) NULL,
  LabReference NVARCHAR(100) NULL,
  ConfirmatoryResult NVARCHAR(100) NULL,
  ConfirmatoryResultDate NVARCHAR(30) NULL,
  DetectedSubstances NVARCHAR(MAX) NULL,
  DeclaredMedications NVARCHAR(MAX) NULL,
  MedicationReviewStatus NVARCHAR(100) NULL,
  MedicationReviewNotes NVARCHAR(MAX) NULL,
  OverrideBACResult NVARCHAR(50) NULL,
  OverrideBACReason NVARCHAR(MAX) NULL,
  OverrideDrugResult NVARCHAR(50) NULL,
  OverrideDrugReason NVARCHAR(MAX) NULL,
  FinalBACOutcome NVARCHAR(100) NULL,
  FinalDrugOutcome NVARCHAR(100) NULL,
  TestStatus NVARCHAR(50) NULL DEFAULT 'Closed',
  IsPending BIT NULL DEFAULT 0,
  IsNonNegative BIT NULL DEFAULT 0,
  Notes NVARCHAR(MAX) NULL,
  CreatedBy INT NULL REFERENCES [User](UserID),
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedBy INT NULL REFERENCES [User](UserID),
  IDSighted BIT NULL DEFAULT 0,
  IDType NVARCHAR(100) NULL,
  IDNumber NVARCHAR(100) NULL,
  LabDrugDetails NVARCHAR(MAX) NULL,
  Creatinine NVARCHAR(100) NULL,
  LabComments NVARCHAR(MAX) NULL,
  LabRequestType NVARCHAR(100) NULL DEFAULT 'specific',
  LabRequestNotes NVARCHAR(MAX) NULL,
  OralSubstances NVARCHAR(MAX) NULL,
  UrineSubstances NVARCHAR(MAX) NULL,
  OralControlLines NVARCHAR(MAX) NULL,
  UrineControlLines NVARCHAR(MAX) NULL,
  OverallAODResult NVARCHAR(100) NULL
);
GO

-- ── Non-negative and Pending Tracking ─────────────────────────────────────────

IF OBJECT_ID('NonNegativeRecord', 'U') IS NULL
CREATE TABLE NonNegativeRecord (
  NNID INT IDENTITY(1,1) PRIMARY KEY,
  TestID INT NOT NULL REFERENCES AODTest(TestID),
  DetectedSubstances NVARCHAR(MAX) NULL,
  TypeOfTest NVARCHAR(50) NULL,
  FollowUpAction NVARCHAR(MAX) NULL,
  Status NVARCHAR(50) NULL DEFAULT 'Open',
  AssignedTo INT NULL REFERENCES [User](UserID),
  ClosedDate NVARCHAR(30) NULL,
  ClosedBy INT NULL REFERENCES [User](UserID),
  ClosureReason NVARCHAR(MAX) NULL,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

IF OBJECT_ID('NonNegativeNote', 'U') IS NULL
CREATE TABLE NonNegativeNote (
  NoteID INT IDENTITY(1,1) PRIMARY KEY,
  NNID INT NOT NULL REFERENCES NonNegativeRecord(NNID),
  NoteText NVARCHAR(MAX) NOT NULL,
  CreatedBy INT NULL REFERENCES [User](UserID),
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

IF OBJECT_ID('PendingResult', 'U') IS NULL
CREATE TABLE PendingResult (
  PendingID INT IDENTITY(1,1) PRIMARY KEY,
  TestID INT NOT NULL REFERENCES AODTest(TestID),
  LabReference NVARCHAR(100) NULL,
  LabExpectedDate NVARCHAR(30) NULL,
  Status NVARCHAR(50) NULL DEFAULT 'Awaiting',
  Comments NVARCHAR(MAX) NULL,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  ResolvedAt NVARCHAR(30) NULL,
  ResolvedBy INT NULL REFERENCES [User](UserID),
  LabResult NVARCHAR(MAX) NULL
);
GO

IF OBJECT_ID('PositiveBACRecord', 'U') IS NULL
CREATE TABLE PositiveBACRecord (
  PosBACID INT IDENTITY(1,1) PRIMARY KEY,
  TestID INT NOT NULL REFERENCES AODTest(TestID),
  MeasuredBAC FLOAT NOT NULL,
  FinalBACOutcome NVARCHAR(100) NULL,
  FollowUpAction NVARCHAR(MAX) NULL,
  Status NVARCHAR(50) NULL DEFAULT 'Open',
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

-- ── Scheduling and Attendance ─────────────────────────────────────────────────

IF OBJECT_ID('ScheduledTest', 'U') IS NULL
CREATE TABLE ScheduledTest (
  ScheduleID INT IDENTITY(1,1) PRIMARY KEY,
  PersonID INT NOT NULL REFERENCES Person(PersonID),
  ScheduledDate NVARCHAR(30) NOT NULL,
  ScheduledTime NVARCHAR(20) NULL,
  TestTypeID INT NULL REFERENCES TestType(TestTypeID),
  Status NVARCHAR(50) NULL DEFAULT 'Scheduled',
  RandomSelectionBatchID NVARCHAR(100) NULL,
  AssignedClinicianID INT NULL REFERENCES Clinician(ClinicianID),
  Notes NVARCHAR(MAX) NULL,
  CreatedBy INT NULL REFERENCES [User](UserID),
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedAt NVARCHAR(30) NULL,
  RescheduledFrom NVARCHAR(30) NULL,
  SourceType NVARCHAR(100) NULL,
  SourceID INT NULL,
  TestNumber NVARCHAR(100) NULL
);
GO

IF OBJECT_ID('RandomTestList', 'U') IS NULL
CREATE TABLE RandomTestList (
  ListID INT IDENTITY(1,1) PRIMARY KEY,
  ListDate NVARCHAR(30) NOT NULL,
  Shift NVARCHAR(50) NOT NULL,
  SourceFileName NVARCHAR(255) NULL,
  ImportedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  ImportedBy INT NULL REFERENCES [User](UserID),
  Notes NVARCHAR(MAX) NULL,
  DefaultEmployerID INT NULL,
  TestTypeID INT NULL
);
GO

IF OBJECT_ID('RandomTestEntry', 'U') IS NULL
CREATE TABLE RandomTestEntry (
  EntryID INT IDENTITY(1,1) PRIMARY KEY,
  ListID INT NULL REFERENCES RandomTestList(ListID),
  EmployeeNumber NVARCHAR(100) NULL,
  EmployeeName NVARCHAR(200) NOT NULL,
  Department NVARCHAR(200) NULL,
  Position NVARCHAR(200) NULL,
  MatchedPersonID INT NULL REFERENCES Person(PersonID),
  Status NVARCHAR(50) NULL DEFAULT 'Pending',
  TestID INT NULL REFERENCES AODTest(TestID),
  StatusNote NVARCHAR(MAX) NULL,
  StatusUpdatedAt NVARCHAR(30) NULL,
  StatusUpdatedBy INT NULL REFERENCES [User](UserID),
  ManualEntry BIT NULL DEFAULT 0,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  EmployerID INT NULL,
  EmployerCategory NVARCHAR(50) NULL
);
GO

IF OBJECT_ID('AttendanceRecord', 'U') IS NULL
CREATE TABLE AttendanceRecord (
  AttendanceID INT IDENTITY(1,1) PRIMARY KEY,
  PersonID INT NOT NULL REFERENCES Person(PersonID),
  ScheduledDate NVARCHAR(30) NOT NULL,
  ScheduleID INT NULL REFERENCES ScheduledTest(ScheduleID),
  Reason NVARCHAR(MAX) NULL,
  Status NVARCHAR(50) NULL DEFAULT 'Did Not Attend',
  FollowUpRequired BIT NULL DEFAULT 0,
  FollowUpNotes NVARCHAR(MAX) NULL,
  CreatedBy INT NULL REFERENCES [User](UserID),
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  ReasonCategory NVARCHAR(100) NULL,
  ScheduledTime NVARCHAR(20) NULL,
  TestTypeID INT NULL,
  RecordedAt NVARCHAR(30) NULL,
  RandomEntryID INT NULL,
  Notes NVARCHAR(MAX) NULL
);
GO

-- ── Patient Tracker / Clinical Events ─────────────────────────────────────────

IF OBJECT_ID('PatientEvent', 'U') IS NULL
CREATE TABLE PatientEvent (
  EventID INT IDENTITY(1,1) PRIMARY KEY,
  EventDate NVARCHAR(30) NOT NULL,
  EventTime NVARCHAR(20) NULL,
  PersonID INT NULL,
  PatientName NVARCHAR(200) NULL,
  Workgroup NVARCHAR(200) NULL,
  WrNwr NVARCHAR(50) NULL,
  BodyLocation NVARCHAR(200) NULL,
  InjuryType NVARCHAR(200) NULL,
  Classification NVARCHAR(100) NULL,
  RtwPlan NVARCHAR(200) NULL,
  DrConsult BIT NULL DEFAULT 0,
  Referral NVARCHAR(200) NULL,
  ClinicianID INT NULL,
  Comment NVARCHAR(MAX) NULL,
  EndOfWeekTracker BIT NULL DEFAULT 0,
  CreatedBy INT NULL,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  WorkgroupEmployerID INT NULL,
  UpdatedAt NVARCHAR(30) NULL,
  UpdatedBy INT NULL,
  EventType NVARCHAR(100) NULL,
  PresentingComplaint NVARCHAR(MAX) NULL,
  Disposition NVARCHAR(MAX) NULL,
  PersonName NVARCHAR(200) NULL
);
GO

IF OBJECT_ID('ReviewAppointment', 'U') IS NULL
CREATE TABLE ReviewAppointment (
  AppointmentID INT IDENTITY(1,1) PRIMARY KEY,
  PersonID INT NOT NULL REFERENCES Person(PersonID) ON DELETE CASCADE,
  AppointmentDate NVARCHAR(30) NOT NULL,
  TimeSlot NVARCHAR(20) NULL,
  Comment NVARCHAR(MAX) NULL,
  ShowCommentOnDashboard BIT NULL DEFAULT 1,
  Status NVARCHAR(50) NULL DEFAULT 'Scheduled',
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  CreatedBy INT NULL,
  UpdatedBy INT NULL,
  PatientName NVARCHAR(200) NULL
);
GO

IF OBJECT_ID('ReferralOption', 'U') IS NULL
CREATE TABLE ReferralOption (
  OptionID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(200) NOT NULL CONSTRAINT UQ_ReferralOption_Name UNIQUE,
  SortOrder INT NULL DEFAULT 0,
  IsActive BIT NULL DEFAULT 1
);
GO

IF OBJECT_ID('PendingMedical', 'U') IS NULL
CREATE TABLE PendingMedical (
  MedicalID INT IDENTITY(1,1) PRIMARY KEY,
  PersonID INT NULL REFERENCES Person(PersonID),
  PersonName NVARCHAR(200) NULL,
  MedicalType NVARCHAR(200) NOT NULL,
  DueDate NVARCHAR(30) NULL,
  ScheduledDate NVARCHAR(30) NULL,
  Status NVARCHAR(50) NOT NULL DEFAULT 'Pending',
  Priority NVARCHAR(50) NOT NULL DEFAULT 'Normal',
  Notes NVARCHAR(MAX) NULL,
  CompletedDate NVARCHAR(30) NULL,
  CreatedAt NVARCHAR(30) NOT NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

-- ── Reporting and Configuration ───────────────────────────────────────────────

IF OBJECT_ID('ReportParameter', 'U') IS NULL
CREATE TABLE ReportParameter (
  ParameterID INT IDENTITY(1,1) PRIMARY KEY,
  ReportType NVARCHAR(100) NOT NULL,
  ParameterName NVARCHAR(200) NOT NULL,
  ParameterValue NVARCHAR(MAX) NULL,
  UserID INT NULL REFERENCES [User](UserID),
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

IF OBJECT_ID('ReportTemplate', 'U') IS NULL
CREATE TABLE ReportTemplate (
  TemplateID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(200) NOT NULL,
  Description NVARCHAR(MAX) NULL,
  ReportId NVARCHAR(200) NULL,
  Config NVARCHAR(MAX) NULL,
  DatePreset NVARCHAR(50) NULL DEFAULT 'month',
  CreatedAt NVARCHAR(30) NOT NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

IF OBJECT_ID('SystemConfig', 'U') IS NULL
CREATE TABLE SystemConfig (
  ConfigID INT IDENTITY(1,1) PRIMARY KEY,
  ConfigKey NVARCHAR(200) NOT NULL CONSTRAINT UQ_SystemConfig_ConfigKey UNIQUE,
  ConfigValue NVARCHAR(MAX) NULL,
  Description NVARCHAR(MAX) NULL,
  UpdatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

IF OBJECT_ID('AppSettings', 'U') IS NULL
CREATE TABLE AppSettings (
  SettingID INT IDENTITY(1,1) PRIMARY KEY,
  SettingKey NVARCHAR(200) NOT NULL CONSTRAINT UQ_AppSettings_SettingKey UNIQUE,
  SettingValue NVARCHAR(MAX) NULL,
  UpdatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  ArchiveSettings NVARCHAR(MAX) NULL
);
GO

-- ── Audit and Attachments ─────────────────────────────────────────────────────

IF OBJECT_ID('AuditLog', 'U') IS NULL
CREATE TABLE AuditLog (
  LogID INT IDENTITY(1,1) PRIMARY KEY,
  [Timestamp] NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UserID INT NULL REFERENCES [User](UserID),
  Action NVARCHAR(50) NOT NULL,
  RecordType NVARCHAR(100) NULL,
  RecordID INT NULL,
  Description NVARCHAR(MAX) NULL,
  OldValues NVARCHAR(MAX) NULL,
  NewValues NVARCHAR(MAX) NULL,
  IPAddress NVARCHAR(45) NULL,
  CreatedAt NVARCHAR(30) NULL
);
GO

IF OBJECT_ID('Attachment', 'U') IS NULL
CREATE TABLE Attachment (
  AttachmentID INT IDENTITY(1,1) PRIMARY KEY,
  RecordType NVARCHAR(100) NOT NULL,
  RecordID INT NOT NULL,
  Category NVARCHAR(100) NULL,
  FileName NVARCHAR(255) NOT NULL,
  OriginalFileName NVARCHAR(255) NULL,
  FilePath NVARCHAR(500) NOT NULL,
  FileSize INT NULL,
  MimeType NVARCHAR(100) NULL,
  Description NVARCHAR(MAX) NULL,
  UploadedBy INT NULL REFERENCES [User](UserID),
  UploadedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

IF OBJECT_ID('Document', 'U') IS NULL
CREATE TABLE Document (
  DocumentID INT IDENTITY(1,1) PRIMARY KEY,
  Title NVARCHAR(200) NOT NULL,
  Description NVARCHAR(MAX) NULL,
  Category NVARCHAR(100) NULL DEFAULT 'General',
  FilePath NVARCHAR(500) NOT NULL,
  FileName NVARCHAR(255) NOT NULL,
  MimeType NVARCHAR(100) NULL,
  FileSize INT NULL DEFAULT 0,
  UploadedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UploadedBy NVARCHAR(200) NULL,
  IsActive BIT NULL DEFAULT 1
);
GO

-- ── SDS Chemical Register ─────────────────────────────────────────────────────

IF OBJECT_ID('Chemical', 'U') IS NULL
CREATE TABLE Chemical (
  ChemicalID INT IDENTITY(1,1) PRIMARY KEY,
  Code NVARCHAR(50) NOT NULL CONSTRAINT UQ_Chemical_Code UNIQUE,
  ProductName NVARCHAR(200) NOT NULL,
  Location NVARCHAR(200) NULL,
  Quantity INT NULL,
  ContainerSize NVARCHAR(100) NULL,
  TotalQuantity NVARCHAR(100) NULL,
  UnitSize NVARCHAR(100) NULL,
  ContainerType NVARCHAR(100) NULL,
  Manufacturer NVARCHAR(200) NULL,
  DGClass NVARCHAR(100) NULL,
  UNNumber NVARCHAR(100) NULL,
  GHSClassification NVARCHAR(200) NULL,
  SignalWord NVARCHAR(50) NULL,
  StorageRequirements NVARCHAR(MAX) NULL,
  Status NVARCHAR(50) NULL DEFAULT 'Active',
  Notes NVARCHAR(MAX) NULL,
  SDSFileName NVARCHAR(255) NULL,
  SDSPath NVARCHAR(500) NULL,
  SDSIssueDate NVARCHAR(30) NULL,
  SDSReviewDue NVARCHAR(30) NULL,
  PhotoFileName NVARCHAR(255) NULL,
  PhotoPath NVARCHAR(500) NULL,
  ReviewDate NVARCHAR(30) NULL,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  UpdatedAt NVARCHAR(30) NULL,
  UpdatedBy INT NULL REFERENCES [User](UserID)
);
GO

-- ── Compliance Checks ─────────────────────────────────────────────────────────

IF OBJECT_ID('ComplianceCheck', 'U') IS NULL
CREATE TABLE ComplianceCheck (
  CheckID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(200) NOT NULL,
  Description NVARCHAR(MAX) NULL,
  FrequencyDays INT NOT NULL DEFAULT 7,
  IsActive BIT NOT NULL DEFAULT 1,
  CreatedAt NVARCHAR(30) NOT NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  FormUrl NVARCHAR(500) NULL
);
GO

IF OBJECT_ID('CheckCompletion', 'U') IS NULL
CREATE TABLE CheckCompletion (
  CompletionID INT IDENTITY(1,1) PRIMARY KEY,
  CheckID INT NOT NULL REFERENCES ComplianceCheck(CheckID) ON DELETE CASCADE,
  CompletedDate NVARCHAR(30) NOT NULL,
  CompletedBy NVARCHAR(200) NOT NULL,
  Notes NVARCHAR(MAX) NULL,
  CreatedAt NVARCHAR(30) NOT NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126)
);
GO

-- ── Archive Tables ────────────────────────────────────────────────────────────

IF OBJECT_ID('ArchiveJob', 'U') IS NULL
CREATE TABLE ArchiveJob (
  JobID INT IDENTITY(1,1) PRIMARY KEY,
  ArchivedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  ArchivedBy NVARCHAR(200) NULL,
  CutoffDate NVARCHAR(30) NOT NULL,
  Note NVARCHAR(MAX) NULL,
  TestsArchived INT NULL DEFAULT 0,
  TrainingArchived INT NULL DEFAULT 0,
  EventsArchived INT NULL DEFAULT 0,
  PersonsArchived INT NULL DEFAULT 0,
  CliniciansArchived INT NULL DEFAULT 0
);
GO

IF OBJECT_ID('ArchivedTest', 'U') IS NULL
CREATE TABLE ArchivedTest (
  ArchiveID INT IDENTITY(1,1) PRIMARY KEY,
  JobID INT NULL REFERENCES ArchiveJob(JobID),
  RestoredAt NVARCHAR(30) NULL,
  OriginalID INT NULL,
  Data NVARCHAR(MAX) NOT NULL
);
GO

IF OBJECT_ID('ArchivedTraining', 'U') IS NULL
CREATE TABLE ArchivedTraining (
  ArchiveID INT IDENTITY(1,1) PRIMARY KEY,
  JobID INT NULL REFERENCES ArchiveJob(JobID),
  RestoredAt NVARCHAR(30) NULL,
  OriginalID INT NULL,
  RecordType NVARCHAR(100) NULL,
  Data NVARCHAR(MAX) NOT NULL
);
GO

IF OBJECT_ID('ArchivedPatientEvent', 'U') IS NULL
CREATE TABLE ArchivedPatientEvent (
  ArchiveID INT IDENTITY(1,1) PRIMARY KEY,
  JobID INT NULL REFERENCES ArchiveJob(JobID),
  RestoredAt NVARCHAR(30) NULL,
  OriginalID INT NULL,
  Data NVARCHAR(MAX) NOT NULL
);
GO

IF OBJECT_ID('ArchivedPerson', 'U') IS NULL
CREATE TABLE ArchivedPerson (
  ArchiveID INT IDENTITY(1,1) PRIMARY KEY,
  JobID INT NULL,
  RestoredAt NVARCHAR(30) NULL,
  OriginalID INT NULL,
  ArchivedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  Reason NVARCHAR(MAX) NULL,
  Data NVARCHAR(MAX) NOT NULL
);
GO

IF OBJECT_ID('ArchivedClinician', 'U') IS NULL
CREATE TABLE ArchivedClinician (
  ArchiveID INT IDENTITY(1,1) PRIMARY KEY,
  JobID INT NULL,
  RestoredAt NVARCHAR(30) NULL,
  OriginalID INT NULL,
  ArchivedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  Reason NVARCHAR(MAX) NULL,
  Data NVARCHAR(MAX) NOT NULL
);
GO

-- ── Training Tracker ─────────────────────────────────────────────────────────

IF OBJECT_ID('Trainer', 'U') IS NULL
CREATE TABLE Trainer (
  TrainerID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(200) NOT NULL,
  Qualifications NVARCHAR(MAX) NULL,
  Email NVARCHAR(255) NULL,
  Phone NVARCHAR(50) NULL,
  IsTrainer BIT NULL DEFAULT 0,
  IsActive BIT NULL DEFAULT 1
);
GO

IF OBJECT_ID('TrainingUnit', 'U') IS NULL
CREATE TABLE TrainingUnit (
  TrainingUnitID INT IDENTITY(1,1) PRIMARY KEY,
  Code NVARCHAR(100) NULL,
  Name NVARCHAR(200) NOT NULL,
  TrainingPackage NVARCHAR(200) NOT NULL,
  Category NVARCHAR(200) NULL,
  IsActive BIT NULL DEFAULT 1,
  CONSTRAINT UQ_TrainingUnit_Name_Package UNIQUE (Name, TrainingPackage)
);
GO

IF OBJECT_ID('CPDType', 'U') IS NULL
CREATE TABLE CPDType (
  CPDTypeID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(200) NOT NULL,
  IsActive BIT NULL DEFAULT 1
);
GO

IF OBJECT_ID('ESOCertUnit', 'U') IS NULL
CREATE TABLE ESOCertUnit (
  UnitID INT IDENTITY(1,1) PRIMARY KEY,
  Name NVARCHAR(200) NOT NULL CONSTRAINT UQ_ESOCertUnit_Name UNIQUE,
  DisplayName NVARCHAR(200) NULL,
  GroupName NVARCHAR(100) NULL DEFAULT 'Standard',
  SortOrder INT NULL DEFAULT 0,
  IsActive BIT NULL DEFAULT 1
);
GO

IF OBJECT_ID('TrainingRecord', 'U') IS NULL
CREATE TABLE TrainingRecord (
  TrainingID INT IDENTITY(1,1) PRIMARY KEY,
  ClinicianID INT NULL REFERENCES Clinician(ClinicianID),
  TrainingDate NVARCHAR(30) NOT NULL,
  TrainingType NVARCHAR(100) NOT NULL,
  Title NVARCHAR(200) NOT NULL,
  Category NVARCHAR(100) NULL,
  Hours FLOAT NULL DEFAULT 0,
  ExpiryDate NVARCHAR(30) NULL,
  Passed BIT NULL DEFAULT 1,
  Notes NVARCHAR(MAX) NULL,
  CreatedBy INT NULL,
  CreatedAt NVARCHAR(30) NULL DEFAULT CONVERT(NVARCHAR(30), CURRENT_TIMESTAMP, 126),
  CompetencyUnit NVARCHAR(200) NULL,
  SecondaryUnit NVARCHAR(200) NULL,
  TrainingPackage NVARCHAR(200) NULL,
  CPDType NVARCHAR(200) NULL,
  Disciplines NVARCHAR(MAX) NULL,
  Interactive NVARCHAR(50) NULL,
  ClinicalVsNonClinical NVARCHAR(50) NULL,
  TrainerVerification BIT NULL DEFAULT 0,
  LearningOutcome NVARCHAR(MAX) NULL,
  TrainerID INT NULL,
  DurationMinutes INT NULL DEFAULT 0
);
GO

IF OBJECT_ID('TrainingAttendee', 'U') IS NULL
CREATE TABLE TrainingAttendee (
  AttendeeID INT IDENTITY(1,1) PRIMARY KEY,
  TrainingID INT NOT NULL,
  TrainerID INT NOT NULL,
  CONSTRAINT UQ_TrainingAttendee_Training_Trainer UNIQUE (TrainingID, TrainerID)
);
GO

-- ── Indexes ──────────────────────────────────────────────────────────────────

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_aodtest_date' AND object_id = OBJECT_ID('AODTest'))
CREATE INDEX idx_aodtest_date ON AODTest(TestDate);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_aodtest_person' AND object_id = OBJECT_ID('AODTest'))
CREATE INDEX idx_aodtest_person ON AODTest(PersonID);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_aodtest_type' AND object_id = OBJECT_ID('AODTest'))
CREATE INDEX idx_aodtest_type ON AODTest(TestTypeID);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_aodtest_pending' AND object_id = OBJECT_ID('AODTest'))
CREATE INDEX idx_aodtest_pending ON AODTest(IsPending);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_aodtest_nonneg' AND object_id = OBJECT_ID('AODTest'))
CREATE INDEX idx_aodtest_nonneg ON AODTest(IsNonNegative);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_auditlog_timestamp' AND object_id = OBJECT_ID('AuditLog'))
CREATE INDEX idx_auditlog_timestamp ON AuditLog([Timestamp]);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_auditlog_user' AND object_id = OBJECT_ID('AuditLog'))
CREATE INDEX idx_auditlog_user ON AuditLog(UserID);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_auditlog_record' AND object_id = OBJECT_ID('AuditLog'))
CREATE INDEX idx_auditlog_record ON AuditLog(RecordType, RecordID);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_attachment_record' AND object_id = OBJECT_ID('Attachment'))
CREATE INDEX idx_attachment_record ON Attachment(RecordType, RecordID);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_attachment_category' AND object_id = OBJECT_ID('Attachment'))
CREATE INDEX idx_attachment_category ON Attachment(Category);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_patientevent_date' AND object_id = OBJECT_ID('PatientEvent'))
CREATE INDEX idx_patientevent_date ON PatientEvent(EventDate);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_patientevent_person' AND object_id = OBJECT_ID('PatientEvent'))
CREATE INDEX idx_patientevent_person ON PatientEvent(PersonID);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_patientevent_type' AND object_id = OBJECT_ID('PatientEvent'))
CREATE INDEX idx_patientevent_type ON PatientEvent(EventType);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_randomlist_date' AND object_id = OBJECT_ID('RandomTestList'))
CREATE INDEX idx_randomlist_date ON RandomTestList(ListDate);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_randomlist_shift' AND object_id = OBJECT_ID('RandomTestList'))
CREATE INDEX idx_randomlist_shift ON RandomTestList(Shift);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_randomentry_list' AND object_id = OBJECT_ID('RandomTestEntry'))
CREATE INDEX idx_randomentry_list ON RandomTestEntry(ListID);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_randomentry_status' AND object_id = OBJECT_ID('RandomTestEntry'))
CREATE INDEX idx_randomentry_status ON RandomTestEntry(Status);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_review_appointment_date' AND object_id = OBJECT_ID('ReviewAppointment'))
CREATE INDEX idx_review_appointment_date ON ReviewAppointment(AppointmentDate);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_review_appointment_person' AND object_id = OBJECT_ID('ReviewAppointment'))
CREATE INDEX idx_review_appointment_person ON ReviewAppointment(PersonID);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_review_appointment_status' AND object_id = OBJECT_ID('ReviewAppointment'))
CREATE INDEX idx_review_appointment_status ON ReviewAppointment(Status);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_review_appointment_patient_name' AND object_id = OBJECT_ID('ReviewAppointment'))
CREATE INDEX idx_review_appointment_patient_name ON ReviewAppointment(PatientName);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_employer_alias_name' AND object_id = OBJECT_ID('EmployerAlias'))
CREATE INDEX idx_employer_alias_name ON EmployerAlias(AliasName);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_chemical_code' AND object_id = OBJECT_ID('Chemical'))
CREATE INDEX idx_chemical_code ON Chemical(Code);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_chemical_location' AND object_id = OBJECT_ID('Chemical'))
CREATE INDEX idx_chemical_location ON Chemical(Location);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_chemical_status' AND object_id = OBJECT_ID('Chemical'))
CREATE INDEX idx_chemical_status ON Chemical(Status);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_chemical_dgclass' AND object_id = OBJECT_ID('Chemical'))
CREATE INDEX idx_chemical_dgclass ON Chemical(DGClass);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'idx_chemical_reviewdue' AND object_id = OBJECT_ID('Chemical'))
CREATE INDEX idx_chemical_reviewdue ON Chemical(SDSReviewDue);
GO

-- ── Seed lookup data ──────────────────────────────────────────────────────────

IF NOT EXISTS (SELECT 1 FROM Sex)
INSERT INTO Sex (Name) VALUES ('Male'), ('Female'), ('Other');
GO

IF NOT EXISTS (SELECT 1 FROM WorkerType)
INSERT INTO WorkerType (Name, Description) VALUES
  ('SCJV Staff', 'Direct employees of SCJV'),
  ('Contractor', 'External contractor personnel');
GO

IF NOT EXISTS (SELECT 1 FROM TestType)
INSERT INTO TestType (Name, Code, Description) VALUES
  ('Pre-Employment/Return-to-Work', 'PRE', 'Testing before employment or returning to work'),
  ('Random', 'RND', 'Randomised selection testing'),
  ('For Cause', 'CAU', 'Reasonable suspicion testing'),
  ('Post Incident', 'INC', 'Testing following a workplace incident'),
  ('Port Authority', 'PA', 'Port authority mandated testing'),
  ('Blanket', 'BLK', 'Site-wide or department-wide testing'),
  ('Did Not Attend', 'DNA', 'Scheduled test where worker did not attend');
GO

IF NOT EXISTS (SELECT 1 FROM ResultClassification)
INSERT INTO ResultClassification (Name, Code) VALUES
  ('Negative', 'NEG'),
  ('Non-Negative', 'NN'),
  ('Refused', 'REF'),
  ('Unable to Test', 'UTT'),
  ('Pending', 'PND'),
  ('Consistent Non-Negative', 'CNN'),
  ('Inconsistent Non-Negative', 'INN');
GO

IF NOT EXISTS (SELECT 1 FROM Role)
INSERT INTO Role (Name, Description, Permissions) VALUES
  ('Administrator', 'Full system access', '["all"]'),
  ('Clinician', 'Enter and manage tests', '["tests.create","tests.read","tests.update","persons.read","reports.read"]'),
  ('Manager', 'View reports and manage non-negative cases', '["tests.read","reports.read","reports.export","nonneg.manage","pending.manage"]'),
  ('Data Analyst', 'Generate and export reports', '["tests.read","reports.read","reports.export","reports.create"]'),
  ('Viewer', 'Read-only access', '["tests.read","reports.read"]');
GO

IF NOT EXISTS (SELECT 1 FROM ReferralOption)
INSERT INTO ReferralOption (Name, SortOrder) VALUES
  ('Return to work', 1),
  ('Camp', 2),
  ('Physio', 3),
  ('Medmate', 4),
  ('GP', 5),
  ('Company Injury Management Team', 6),
  ('ED', 7);
GO

IF NOT EXISTS (SELECT 1 FROM SystemConfig)
INSERT INTO SystemConfig (ConfigKey, ConfigValue, Description) VALUES
  ('BAC_POSITIVE_THRESHOLD', '0.05', 'BAC level at or above which result is positive'),
  ('BAC_NONNEG_THRESHOLD', '0.02', 'BAC level at or above which result requires review'),
  ('COMPANY_NAME', 'SCJV', 'Organisation name for reports'),
  ('LAB_NAME', 'Testing Laboratory', 'Default laboratory name');
GO

PRINT 'AODTracker MSSQL schema applied successfully.';
GO
