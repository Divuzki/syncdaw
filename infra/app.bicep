// The SyncDAW server: website, API and live connections in one container app.
param name string
param location string
param tags object
param image string
param core object
param settings object
param customDomain string
param certificateId string
param minReplicas int
param maxReplicas int
param emailFrom string
param googleClientId string
param alertEmail string
@secure()
param dbPassword string
@secure()
param appSecret string
@secure()
param turnSecret string
@secure()
param googleClientSecret string
@secure()
param stripeSecretKey string
@secure()
param stripeWebhookSecret string

var hostname = 'app-${name}.${core.environmentDomain}'
var url = 'https://${!empty(certificateId) ? customDomain : hostname}'
var useStripe = !empty(stripeSecretKey) && !empty(stripeWebhookSecret)
var useGoogle = !empty(googleClientId) && !empty(googleClientSecret)

resource comms 'Microsoft.Communication/communicationServices@2023-04-01' existing = { name: core.commsName }

var secrets = concat([
  { name: 'email', value: comms.listKeys().primaryConnectionString }
  { name: 'database-url', value: 'postgres://syncdaw:${uriComponent(dbPassword)}@${core.dbHost}:5432/syncdaw?sslmode=verify-full' }
  { name: 'app-secret', value: appSecret }
  { name: 'turn-secret', value: turnSecret }
], useStripe ? [
  { name: 'stripe-secret-key', value: stripeSecretKey }
  { name: 'stripe-webhook-secret', value: stripeWebhookSecret }
] : [], useGoogle ? [ { name: 'google-client-secret', value: googleClientSecret } ] : [])

var env = concat([
  { name: 'NODE_ENV', value: 'production' }
  { name: 'PORT', value: '8080' }
  { name: 'PUBLIC_URL', value: url }
  { name: 'DATABASE_URL', secretRef: 'database-url' }
  { name: 'APP_SECRET', secretRef: 'app-secret' }
  { name: 'STORAGE_ACCOUNT_URL', value: core.blobUrl }
  { name: 'EMAIL_CONNECTION_STRING', secretRef: 'email' }
  { name: 'EMAIL_FROM', value: empty(emailFrom) ? core.mailFrom : emailFrom }
  { name: 'TURN_URLS', value: 'turn:${core.relayIp}:3478?transport=udp,turn:${core.relayIp}:3478?transport=tcp,turn:${core.relayIp}:443?transport=tcp' }
  { name: 'TURN_SECRET', secretRef: 'turn-secret' }
  // Tells Azure's libraries which identity to use.
  { name: 'AZURE_CLIENT_ID', value: core.identityClientId }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: core.insights }
], map(items(settings), s => { name: s.key, value: s.value }), useStripe ? [
  { name: 'STRIPE_SECRET_KEY', secretRef: 'stripe-secret-key' }
  { name: 'STRIPE_WEBHOOK_SECRET', secretRef: 'stripe-webhook-secret' }
] : [], useGoogle ? [
  { name: 'GOOGLE_CLIENT_ID', value: googleClientId }
  { name: 'GOOGLE_CLIENT_SECRET', secretRef: 'google-client-secret' }
] : [])

var ready = !empty(image)

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: 'app-${name}'
  location: location
  tags: tags
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${core.identityId}': {} } }
  properties: {
    environmentId: core.environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: ready ? 8080 : 80
        transport: 'auto'
        allowInsecure: false
        customDomains: empty(certificateId) ? [] : [ { name: customDomain, certificateId: certificateId, bindingType: 'SniEnabled' } ]
      }
      registries: [ { server: core.registryServer, identity: core.identityId } ]
      secrets: secrets
    }
    template: {
      terminationGracePeriodSeconds: 30
      containers: [
        {
          name: 'server'
          image: ready ? image : 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: env
          probes: ready ? [
            { type: 'Startup', httpGet: { path: '/readyz', port: 8080 }, periodSeconds: 3, failureThreshold: 40 }
            { type: 'Readiness', httpGet: { path: '/readyz', port: 8080 }, periodSeconds: 10 }
            { type: 'Liveness', httpGet: { path: '/healthz', port: 8080 }, periodSeconds: 20 }
          ] : []
        }
      ]
      scale: { minReplicas: minReplicas, maxReplicas: maxReplicas, rules: [ { name: 'http', http: { metadata: { concurrentRequests: '150' } } } ] }
    }
  }
}

resource watch 'Microsoft.Insights/webtests@2022-06-15' = if (ready && !empty(alertEmail)) {
  name: 'watch-${name}'
  location: location
  tags: union(tags, { 'hidden-link:${core.insightsId}': 'Resource' })
  kind: 'standard'
  properties: {
    SyntheticMonitorId: 'watch-${name}'
    Name: 'SyncDAW is up'
    Enabled: true
    Frequency: 300
    Timeout: 30
    Kind: 'standard'
    RetryEnabled: true
    Locations: [ { Id: 'us-va-ash-azr' }, { Id: 'emea-gb-db3-azr' }, { Id: 'apac-sg-sin-azr' } ]
    Request: { RequestUrl: '${url}/readyz', HttpVerb: 'GET' }
    ValidationRules: { ExpectedHttpStatusCode: 200, SSLCheck: true, SSLCertRemainingLifetimeCheck: 7 }
  }
}
resource down 'Microsoft.Insights/metricAlerts@2018-03-01' = if (ready && !empty(alertEmail)) {
  name: 'alert-${name}-down'
  location: 'global'
  tags: tags
  properties: {
    description: 'SyncDAW can\'t be reached from at least two places.'
    severity: 0
    enabled: true
    scopes: [ watch.id, core.insightsId ]
    evaluationFrequency: 'PT1M'
    windowSize: 'PT5M'
    criteria: { 'odata.type': 'Microsoft.Azure.Monitor.WebtestLocationAvailabilityCriteria', webTestId: watch.id, componentId: core.insightsId, failedLocationCount: 2 }
    actions: [ { actionGroupId: core.actionGroupId } ]
  }
}

output appName string = app.name
output url string = url
output defaultHostname string = hostname
output domainVerificationId string = app.properties.customDomainVerificationId
