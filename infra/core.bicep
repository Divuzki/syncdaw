// Database, file storage, email, logs, the call relay, and the server's identity.
param name string
param location string
param tags object
@secure()
param dbPassword string
param dbSku string
param dbHighAvailability bool
@secure()
param turnSecret string
@secure()
param relayPassword string
param alertEmail string

var suffix = uniqueString(subscription().id, resourceGroup().id)

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${name}'
  location: location
  tags: tags
}

// ── Logs ───────────────────────────────────────────────────────────────────
resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${name}'
  location: location
  tags: tags
  properties: { sku: { name: 'PerGB2018' }, retentionInDays: 30, workspaceCapping: { dailyQuotaGb: 2 } }
}
resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: 'appi-${name}'
  location: location
  tags: tags
  kind: 'web'
  properties: { Application_Type: 'web', WorkspaceResourceId: logs.id }
}

// ── Network ────────────────────────────────────────────────────────────────
resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: 'vnet-${name}'
  location: location
  tags: tags
  properties: {
    addressSpace: { addressPrefixes: [ '10.20.0.0/16' ] }
    subnets: [
      {
        name: 'app'
        properties: { addressPrefix: '10.20.0.0/23', delegations: [ { name: 'aca', properties: { serviceName: 'Microsoft.App/environments' } } ] }
      }
      {
        name: 'db'
        properties: { addressPrefix: '10.20.2.0/28', delegations: [ { name: 'pg', properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' } } ] }
      }
      {
        name: 'relay'
        properties: { addressPrefix: '10.20.3.0/28', networkSecurityGroup: { id: relayNsg.id } }
      }
    ]
  }
}

// ── Database: private, reachable only from the server's network ────────────
resource dbZone 'Microsoft.Network/privateDnsZones@2020-06-01' = {
  name: '${name}.private.postgres.database.azure.com'
  location: 'global'
  tags: tags
  resource link 'virtualNetworkLinks' = {
    name: 'link'
    location: 'global'
    properties: { registrationEnabled: false, virtualNetwork: { id: vnet.id } }
  }
}
resource db 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: 'psql-${name}-${suffix}'
  location: location
  tags: tags
  sku: { name: dbSku, tier: startsWith(dbSku, 'Standard_B') ? 'Burstable' : startsWith(dbSku, 'Standard_E') ? 'MemoryOptimized' : 'GeneralPurpose' }
  properties: {
    version: '16'
    administratorLogin: 'syncdaw'
    administratorLoginPassword: dbPassword
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: 14, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: dbHighAvailability ? 'ZoneRedundant' : 'Disabled' }
    network: { delegatedSubnetResourceId: vnet.properties.subnets[1].id, privateDnsZoneArmResourceId: dbZone.id }
  }
  dependsOn: [ dbZone::link ]
  resource main 'databases' = { name: 'syncdaw' }
}

// ── Files ──────────────────────────────────────────────────────────────────
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: take('st${replace(name, '-', '')}${suffix}', 24)
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_ZRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
  resource blobs 'blobServices' = {
    name: 'default'
    properties: {
      // Links are signed and short-lived, so any origin may use one it has been given.
      cors: { corsRules: [ { allowedOrigins: [ '*' ], allowedMethods: [ 'GET', 'HEAD', 'PUT', 'OPTIONS' ], allowedHeaders: [ '*' ], exposedHeaders: [ '*' ], maxAgeInSeconds: 3600 } ] }
      deleteRetentionPolicy: { enabled: true, days: 14 }
    }
    resource projects 'containers' = { name: 'projects', properties: { publicAccess: 'None' } }
  }
  resource lifecycle 'managementPolicies' = {
    name: 'default'
    properties: {
      policy: {
        rules: [
          {
            name: 'cool-old-versions'
            type: 'Lifecycle'
            definition: { filters: { blobTypes: [ 'blockBlob' ] }, actions: { baseBlob: { tierToCool: { daysAfterModificationGreaterThan: 60 } } } }
          }
        ]
      }
    }
    dependsOn: [ blobs ]
  }
}
var blobContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
resource storageRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, identity.id, blobContributor)
  properties: { principalId: identity.properties.principalId, principalType: 'ServicePrincipal', roleDefinitionId: blobContributor }
}

// ── Email ──────────────────────────────────────────────────────────────────
resource mail 'Microsoft.Communication/emailServices@2023-04-01' = {
  name: 'mail-${name}-${suffix}'
  location: 'global'
  tags: tags
  properties: { dataLocation: 'United States' }
  resource azureDomain 'domains' = {
    name: 'AzureManagedDomain'
    location: 'global'
    properties: { domainManagement: 'AzureManaged', userEngagementTracking: 'Disabled' }
  }
}
resource comms 'Microsoft.Communication/communicationServices@2023-04-01' = {
  name: 'acs-${name}-${suffix}'
  location: 'global'
  tags: tags
  properties: { dataLocation: 'United States', linkedDomains: [ mail::azureDomain.id ] }
}
// ── Images ─────────────────────────────────────────────────────────────────
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: take('cr${replace(name, '-', '')}${suffix}', 50)
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}
var acrPull = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')
resource pullRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: guid(registry.id, identity.id, acrPull)
  properties: { principalId: identity.properties.principalId, principalType: 'ServicePrincipal', roleDefinitionId: acrPull }
}

resource environment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-${name}'
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: { destination: 'log-analytics', logAnalyticsConfiguration: { customerId: logs.properties.customerId, sharedKey: logs.listKeys().primarySharedKey } }
    vnetConfiguration: { infrastructureSubnetId: vnet.properties.subnets[0].id }
    workloadProfiles: [ { name: 'Consumption', workloadProfileType: 'Consumption' } ]
  }
}

// ── Relay: carries sound and picture for people whose networks block direct connections ──
resource relayNsg 'Microsoft.Network/networkSecurityGroups@2024-01-01' = {
  name: 'nsg-${name}-relay'
  location: location
  tags: tags
  properties: {
    securityRules: [
      { name: 'turn-udp', properties: { priority: 100, direction: 'Inbound', access: 'Allow', protocol: 'Udp', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '3478' } }
      { name: 'turn-tcp', properties: { priority: 110, direction: 'Inbound', access: 'Allow', protocol: 'Tcp', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRanges: [ '3478', '443' ] } }
      { name: 'relay-ports', properties: { priority: 120, direction: 'Inbound', access: 'Allow', protocol: 'Udp', sourceAddressPrefix: '*', sourcePortRange: '*', destinationAddressPrefix: '*', destinationPortRange: '49152-65535' } }
    ]
  }
}
resource relayIp 'Microsoft.Network/publicIPAddresses@2024-01-01' = {
  name: 'pip-${name}-relay'
  location: location
  tags: tags
  sku: { name: 'Standard' }
  properties: { publicIPAllocationMethod: 'Static' }
}
resource relayNic 'Microsoft.Network/networkInterfaces@2024-01-01' = {
  name: 'nic-${name}-relay'
  location: location
  tags: tags
  properties: {
    ipConfigurations: [ { name: 'ip', properties: { subnet: { id: vnet.properties.subnets[2].id }, publicIPAddress: { id: relayIp.id }, privateIPAllocationMethod: 'Dynamic' } } ]
  }
}
resource relay 'Microsoft.Compute/virtualMachines@2024-07-01' = {
  name: 'vm-${name}-relay'
  location: location
  tags: tags
  properties: {
    hardwareProfile: { vmSize: 'Standard_B1s' }
    storageProfile: {
      imageReference: { publisher: 'Canonical', offer: 'ubuntu-24_04-lts', sku: 'server', version: 'latest' }
      osDisk: { createOption: 'FromImage', managedDisk: { storageAccountType: 'StandardSSD_LRS' }, deleteOption: 'Delete' }
    }
    osProfile: {
      computerName: 'relay'
      adminUsername: 'syncdaw'
      // Never used: the network refuses SSH, and Azure's Run Command covers maintenance.
      adminPassword: relayPassword
      customData: base64(replace(replace(loadTextContent('relay.cloud-init.yaml'), '__SECRET__', turnSecret), '__PUBLIC_IP__', relayIp.properties.ipAddress))
      linuxConfiguration: { patchSettings: { patchMode: 'AutomaticByPlatform', automaticByPlatformSettings: { rebootSetting: 'IfRequired' } } }
    }
    networkProfile: { networkInterfaces: [ { id: relayNic.id } ] }
  }
}

resource alerts 'Microsoft.Insights/actionGroups@2023-01-01' = if (!empty(alertEmail)) {
  name: 'ag-${name}'
  location: 'global'
  tags: tags
  properties: { groupShortName: 'syncdaw', enabled: true, emailReceivers: [ { name: 'owner', emailAddress: alertEmail, useCommonAlertSchema: true } ] }
}
resource dbAlert 'Microsoft.Insights/metricAlerts@2018-03-01' = if (!empty(alertEmail)) {
  name: 'alert-${name}-db-storage'
  location: 'global'
  tags: tags
  properties: {
    description: 'The database disk is over 80% full.'
    severity: 2
    enabled: true
    scopes: [ db.id ]
    evaluationFrequency: 'PT15M'
    windowSize: 'PT1H'
    criteria: { 'odata.type': 'Microsoft.Azure.Monitor.SingleResourceMultipleMetricCriteria', allOf: [ { name: 'storage', criterionType: 'StaticThresholdCriterion', metricName: 'storage_percent', operator: 'GreaterThan', threshold: 80, timeAggregation: 'Average' } ] }
    actions: [ { actionGroupId: alerts.id } ]
  }
}

output identityPrincipalId string = identity.properties.principalId
output forApp object = {
  identityId: identity.id
  identityClientId: identity.properties.clientId
  environmentId: environment.id
  environmentName: environment.name
  environmentDomain: environment.properties.defaultDomain
  registryName: registry.name
  registryServer: registry.properties.loginServer
  dbHost: db.properties.fullyQualifiedDomainName
  blobUrl: storage.properties.primaryEndpoints.blob
  commsName: comms.name
  mailFrom: 'DoNotReply@${mail::azureDomain.properties.mailFromSenderDomain}'
  relayIp: relayIp.properties.ipAddress
  insights: insights.properties.ConnectionString
  insightsId: insights.id
  actionGroupId: !empty(alertEmail) ? alerts.id : ''
}
