// components/CompanyManagement.js
import React, { useState, useEffect } from 'react';
import { Container, Badge, Card, Button, Row, Col, Alert } from 'react-bootstrap';
import { FaBuilding, FaCodeBranch } from 'react-icons/fa';
import CompanySplitWizard from './CompanySplitWizard';
import axios from 'axios';
import DashboardLayout from './DashboardLayout';

const SplitCompany = () => {
    const [companies, setCompanies] = useState([]);
    const [fiscalYears, setFiscalYears] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [showSplitWizard, setShowSplitWizard] = useState(false);
      const [filteredCompanies, setFilteredCompanies] = useState([]);
    
      const [user, setUser] = useState(null);
      const [isAdminOrSupervisor, setIsAdminOrSupervisor] = useState(false);

    const api = axios.create({
        baseURL: process.env.REACT_APP_API_BASE_URL,
        withCredentials: true,
    });

     useEffect(() => {
    const fetchData = async () => {
      try {
        setLoading(true);

        // Fetch user data - response contains { user: { ... } }
        const userRes = await api.get('/api/auth/me');
        const userData = userRes.data.user;
        setUser(userData);
        setIsAdminOrSupervisor(userData.isAdmin || userData.role === 'Supervisor');

        // Fetch companies
        const companiesRes = await api.get('/api/user-companies');
        setCompanies(companiesRes.data);
        setFilteredCompanies(companiesRes.data);

        setLoading(false);
      } catch (err) {
        setError(err.response?.data?.message || 'Failed to fetch data');
        setLoading(false);
      }
    };

    fetchData();
  }, []);


    useEffect(() => {
        fetchData();
    }, []);

    const fetchData = async () => {
        try {
            setLoading(true);
            setError(null);

            console.log('Fetching companies and fiscal years...');

            // Use your actual endpoints
            const [companiesResponse, fiscalYearsResponse] = await Promise.all([
                api.get('/api/user-companies'), // Your actual endpoint
                api.get('/api/switch-fiscal-year')      // Your actual endpoint
            ]);

            console.log('Companies response:', companiesResponse);
            console.log('Fiscal years response:', fiscalYearsResponse);

            // Handle companies response - it returns array directly
            let companiesData = [];
            if (Array.isArray(companiesResponse.data)) {
                companiesData = companiesResponse.data;
            } else if (companiesResponse.data && companiesResponse.data.success) {
                companiesData = companiesResponse.data.data || [];
            }

            console.log('Companies data:', companiesData);
            setCompanies(companiesData);

            // Handle fiscal years response - from your switch-fiscal-year endpoint
            let fiscalYearsData = [];
            if (fiscalYearsResponse.data && fiscalYearsResponse.data.success) {
                fiscalYearsData = fiscalYearsResponse.data.data?.fiscalYears || [];
            } else if (fiscalYearsResponse.data && fiscalYearsResponse.data.fiscalYears) {
                fiscalYearsData = fiscalYearsResponse.data.fiscalYears;
            }

            console.log('Fiscal years data:', fiscalYearsData);
            setFiscalYears(fiscalYearsData);

        } catch (err) {
            console.error('Error fetching data:', err);
            setError(`Failed to load data: ${err.response?.data?.message || err.message}`);
        } finally {
            setLoading(false);
        }
    };

    const handleSplitSuccess = () => {
        setShowSplitWizard(false);
        fetchData();
    };

    if (loading) {
        return (
            <Container className="mt-4">
                <div className="text-center">
                    <div className="spinner-border text-primary" role="status">
                        <span className="visually-hidden">Loading...</span>
                    </div>
                    <p className="mt-2">Loading companies...</p>
                </div>
            </Container>
        );
    }

    return (
        <DashboardLayout user={user} isAdminOrSupervisor={isAdminOrSupervisor}>
            <Container className="py-4">
                <Row className="mb-4">
                    <Col>
                        <h1 className="d-flex align-items-center">
                            <FaBuilding className="me-3 text-primary" />
                            Company Management
                        </h1>
                        <p className="text-muted">
                            Manage your companies and split them by fiscal year
                        </p>
                    </Col>
                    <Col xs="auto">
                        <Button
                            variant="primary"
                            onClick={() => setShowSplitWizard(true)}
                            className="d-flex align-items-center"
                            disabled={companies.length === 0}
                        >
                            <FaCodeBranch className="me-2" />
                            Split Company by Fiscal Year
                            {companies.length === 0 && ' (No companies)'}
                        </Button>
                    </Col>
                </Row>

                {error && (
                    <Alert variant="danger" className="mb-4">
                        <strong>Error:</strong> {error}
                    </Alert>
                )}

                {/* Debug info */}
                <Alert variant="info" className="mb-4">
                    <strong>Data Status:</strong>
                    <br />
                    Companies: {companies.length}
                    <br />
                    Fiscal Years: {fiscalYears.length}
                    {fiscalYears.length > 0 && (
                        <div className="mt-2">
                            <small>
                                Fiscal years from: {fiscalYears[0]?.company?.name || 'current company'}
                            </small>
                        </div>
                    )}
                </Alert>

                {companies.length === 0 ? (
                    <Alert variant="warning">
                        <h5>No Companies Found</h5>
                        <p>
                            You don't have access to any companies yet.
                            {/* {req.user?.isAdminOrSupervisor && " Create a company to get started."} */}
                        </p>
                    </Alert>
                ) : (
                    <Row>
                        {companies.map(company => (
                            <Col md={6} lg={4} key={company._id} className="mb-4">
                                <Card className="h-100">
                                    <Card.Header className="bg-light d-flex justify-content-between align-items-center">
                                        <h5 className="mb-0">{company.name}</h5>
                                        <Badge bg="primary">{company.tradeType}</Badge>
                                    </Card.Header>
                                    <Card.Body>
                                        <p className="text-muted mb-2">
                                            <strong>Email:</strong> {company.email || 'N/A'}
                                        </p>
                                        <p className="text-muted mb-2">
                                            <strong>Phone:</strong> {company.phone || 'N/A'}
                                        </p>
                                        <p className="text-muted mb-2">
                                            <strong>Date Format:</strong> {company.dateFormat || 'N/A'}
                                        </p>
                                        <p className="text-muted mb-0">
                                            <strong>ID:</strong> <code>{company._id}</code>
                                        </p>
                                    </Card.Body>
                                    <Card.Footer>
                                        <small className="text-muted">
                                            Created: {new Date(company.createdAt).toLocaleDateString()}
                                        </small>
                                    </Card.Footer>
                                </Card>
                            </Col>
                        ))}
                    </Row>
                )}

                {companies.length > 0 && (
                    <CompanySplitWizard
                        show={showSplitWizard}
                        onHide={() => setShowSplitWizard(false)}
                        companies={companies}
                        fiscalYears={fiscalYears}
                        currentCompany={companies[0]}
                        onSuccess={handleSplitSuccess}
                    />
                )}
            </Container>
        </DashboardLayout>
    );
};

export default SplitCompany;