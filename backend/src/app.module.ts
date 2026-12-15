import { Module, type DynamicModule } from '@nestjs/common';
import { InboxController } from './notifications/inbox.controller';
import { LabOrdersController } from './laboratory/orders.controller';
import { LabCatalogueController } from './laboratory/catalogue.controller';
import { InventoryController } from './pharmacy/inventory.controller';
import { InvoicesController } from './billing/invoices.controller';
import { GatewayWebhooksController } from './billing/gateway-webhooks.controller';
import { InsuranceController } from './billing/insurance.controller';
import { BillingDocumentsController } from './billing/billing-documents.controller';
import { AdmissionsController } from './wards/admissions.controller';
import { FacilitiesController } from './wards/facilities.controller';
import { HealthController } from './health.controller';
import { AuthController } from './auth/auth.controller';
import { AuthRuntime } from './auth/auth-runtime';
import { APP_GUARD } from '@nestjs/core';
import { RolesGuard } from './auth/roles.guard';
import { SubscriptionsController } from './hospitals/subscriptions.controller';
import { HospitalsController } from './hospitals/hospitals.controller';
import { DepartmentsController } from './departments/departments.controller';
import { DoctorsController } from './doctors/doctors.controller';
import { AppointmentsController } from './appointments/appointments.controller';
import { AttachmentsController } from './medical-records/attachments.controller';
import { PrescriptionsController } from './prescriptions/prescriptions.controller';
import { MedicalRecordsController } from './medical-records/medical-records.controller';
import { PatientsController } from './patients/patients.controller';
import { StaffController } from './staff/staff.controller';
import { SearchController } from './search/search.controller';
import { AnalyticsController } from './analytics/analytics.controller';
import { AuditController } from './audit/audit.controller';
import { UsersController } from './auth/users.controller';

@Module({ controllers: [HealthController] })
export class AppModule {
  static withAuth(runtime: AuthRuntime): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        AuthController,
        UsersController,
        HospitalsController,
        SubscriptionsController,
        DepartmentsController,
        StaffController,
        DoctorsController,
        PatientsController,
        AppointmentsController,
        MedicalRecordsController,
        AttachmentsController,
        PrescriptionsController,
        AuditController,
        AnalyticsController,
        SearchController,
        FacilitiesController,
        AdmissionsController,
        InvoicesController,
        GatewayWebhooksController,
        BillingDocumentsController,
        InsuranceController,
        InventoryController,
        LabCatalogueController,
        LabOrdersController,
        InboxController,
      ],
      providers: [
        { provide: AuthRuntime, useValue: runtime },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
      exports: [AuthRuntime],
    };
  }
}
